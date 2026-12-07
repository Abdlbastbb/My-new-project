// Test-only global fetch interceptor loaded exclusively by tests/billing.e2e.ts via Node --import
// Intercepts outbound calls to api-m.sandbox.paypal.com and api-m.paypal.com in isolated E2E child processes
// so real Express HTTP routes in server.ts can be verified end-to-end without inserting test backdoors into server.ts.

const realFetch = globalThis.fetch.bind(globalThis);

const mockSubscriptions = new Map<string, Record<string, any>>();
const mockProducts: Array<Record<string, any>> = [
  {
    id: 'PROD-SENTINEL-001',
    name: 'SENTINEL AI Security Platform',
    type: 'SERVICE',
    category: 'SOFTWARE',
  },
];
const defaultPlanDefs: Record<string, { name: string; value: string; unit: string; trial?: boolean }> = {
  'P-STARTERMONTHLY001': { name: 'SENTINEL Starter (Monthly)', value: '39.00', unit: 'MONTH' },
  'P-PROMONTHLY000001': { name: 'SENTINEL Professional (Monthly)', value: '129.00', unit: 'MONTH' },
  'P-PROANNUAL0000001': { name: 'SENTINEL Professional (Annual)', value: '1290.00', unit: 'YEAR' },
  'P-COMPANYANNUAL001': { name: 'SENTINEL Company (Annual)', value: '3600.00', unit: 'YEAR', trial: true },
};
const dynamicPlans = new Map<string, Record<string, any>>();
const mockWebhooks = new Map<string, { id: string; url: string; event_types: Array<{ name: string }> }>();
let subSeq = 0;
let planSeq = 0;
let whSeq = 0;

function buildPlanRecord(
  id: string,
  def: { name: string; value: string; unit: string; trial?: boolean }
): Record<string, any> {
  return {
    id,
    name: def.name,
    status: 'ACTIVE',
    billing_cycles: [
      ...(def.trial
        ? [{ tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 7 } }]
        : []),
      {
        tenure_type: 'REGULAR',
        frequency: { interval_unit: def.unit, interval_count: 1 },
        pricing_scheme: { fixed_price: { value: def.value, currency_code: 'USD' } },
      },
    ],
  };
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return realFetch(input, init);
  }

  if (parsed.hostname !== 'api-m.sandbox.paypal.com' && parsed.hostname !== 'api-m.paypal.com') {
    return realFetch(input, init);
  }

  const method = (init?.method || 'GET').toUpperCase();
  const bodyStr = typeof init?.body === 'string' ? init.body : '';
  const body =
    bodyStr && parsed.pathname !== '/v1/oauth2/token'
      ? (JSON.parse(bodyStr) as Record<string, any>)
      : {};

  if (parsed.pathname === '/v1/oauth2/token' && method === 'POST') {
    const authHeader = String((init?.headers as Record<string, string> | undefined)?.Authorization || '');
    const decoded = authHeader.startsWith('Basic ')
      ? Buffer.from(authHeader.slice(6), 'base64').toString('utf8')
      : '';
    if (decoded.includes('MISMATCH_SECRET')) {
      return jsonRes(401, { error: 'invalid_client', error_description: 'Client Authentication failed' });
    }
    return jsonRes(200, { access_token: 'e2e_paypal_access_token', expires_in: 3600 });
  }

  if (parsed.pathname === '/v1/catalogs/products' && method === 'GET') {
    return jsonRes(200, { total_items: mockProducts.length, products: mockProducts });
  }

  if (parsed.pathname === '/v1/catalogs/products' && method === 'POST') {
    const prod = {
      id: `PROD-E2E-${mockProducts.length + 1}`,
      name: body.name || 'SENTINEL AI Security Platform',
      type: body.type || 'SERVICE',
      category: body.category || 'SOFTWARE',
    };
    mockProducts.push(prod);
    return jsonRes(201, prod);
  }

  if (parsed.pathname === '/v1/billing/plans' && method === 'GET') {
    const allPlans = [
      ...Object.entries(defaultPlanDefs).map(([id, def]) => ({ id, name: def.name, status: 'ACTIVE' })),
      ...Array.from(dynamicPlans.values()).map((p) => ({ id: p.id, name: p.name, status: p.status })),
    ];
    return jsonRes(200, { total_items: allPlans.length, plans: allPlans });
  }

  if (parsed.pathname === '/v1/billing/plans' && method === 'POST') {
    planSeq += 1;
    const planId = `P-E2ECREATED${String(planSeq).padStart(7, '0')}`;
    const rec = {
      id: planId,
      product_id: body.product_id,
      name: body.name,
      status: body.status || 'ACTIVE',
      billing_cycles: body.billing_cycles || [],
    };
    dynamicPlans.set(planId, rec);
    return jsonRes(201, rec);
  }

  if (parsed.pathname.startsWith('/v1/billing/plans/') && method === 'GET') {
    const planId = parsed.pathname.split('/').pop()!;
    const dyn = dynamicPlans.get(planId);
    if (dyn) return jsonRes(200, dyn);
    const cfg = defaultPlanDefs[planId];
    if (!cfg) return jsonRes(404, { message: `Plan ${planId} not found` });
    return jsonRes(200, buildPlanRecord(planId, cfg));
  }

  if (parsed.pathname === '/v1/notifications/webhooks' && method === 'GET') {
    return jsonRes(200, { webhooks: Array.from(mockWebhooks.values()) });
  }

  if (parsed.pathname === '/v1/notifications/webhooks' && method === 'POST') {
    whSeq += 1;
    const whId = `WH-E2E-${String(whSeq).padStart(4, '0')}`;
    const rec = {
      id: whId,
      url: String(body.url || ''),
      event_types: Array.isArray(body.event_types) ? body.event_types : [],
    };
    mockWebhooks.set(whId, rec);
    return jsonRes(201, rec);
  }

  if (parsed.pathname.startsWith('/v1/notifications/webhooks/') && method === 'PATCH') {
    const whId = decodeURIComponent(parsed.pathname.split('/').pop()!);
    const existing = mockWebhooks.get(whId);
    if (!existing) return jsonRes(404, { message: 'Webhook not found' });
    if (Array.isArray(body)) {
      const replaceEvt = body.find((op: any) => op.path === '/event_types');
      if (replaceEvt && Array.isArray(replaceEvt.value)) {
        existing.event_types = replaceEvt.value;
      }
    }
    return jsonRes(200, existing);
  }

  if (parsed.pathname === '/v1/billing/subscriptions' && method === 'POST') {
    subSeq += 1;
    const subId = `I-E2EPAYPAL${String(subSeq).padStart(4, '0')}`;
    const rec = {
      id: subId,
      status: 'APPROVAL_PENDING',
      plan_id: body.plan_id,
      custom_id: body.custom_id,
      subscriber: { ...body.subscriber, payer_id: `PAYER_E2E_${subSeq}` },
      links: [
        {
          rel: 'approve',
          href: `https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=${subId}`,
          method: 'GET',
        },
      ],
    };
    mockSubscriptions.set(subId, rec);
    return jsonRes(201, rec);
  }

  if (parsed.pathname.match(/^\/v1\/billing\/subscriptions\/[^/]+$/) && method === 'GET') {
    const subId = parsed.pathname.split('/').pop()!;
    let rec = mockSubscriptions.get(subId);
    if (!rec && subId === 'I-E2EACTIVE0001') {
      rec = {
        id: subId,
        status: 'ACTIVE',
        plan_id: 'P-STARTERMONTHLY001',
        custom_id: JSON.stringify({ orgId: 'org_demo_sentinel' }),
        start_time: new Date().toISOString(),
        subscriber: { payer_id: 'PAYER_E2E_ACT1', email_address: 'admin@sentinel.demo' },
        billing_info: {
          next_billing_time: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          last_payment: {
            amount: { value: '39.00', currency_code: 'USD' },
            time: new Date().toISOString(),
          },
        },
      };
      mockSubscriptions.set(subId, rec);
    }
    if (!rec) return jsonRes(404, { message: 'Subscription not found' });
    return jsonRes(200, rec);
  }

  if (parsed.pathname.endsWith('/revise') && method === 'POST') {
    const subId = parsed.pathname.split('/')[4];
    const existing = mockSubscriptions.get(subId) ?? {
      id: subId,
      status: 'ACTIVE',
      plan_id: body.plan_id,
      custom_id: JSON.stringify({ orgId: 'org_demo_sentinel' }),
      start_time: new Date().toISOString(),
      subscriber: { payer_id: 'PAYER_E2E_ACT1' },
      billing_info: { next_billing_time: new Date(Date.now() + 365 * 86_400_000).toISOString() },
    };
    existing.plan_id = body.plan_id;
    mockSubscriptions.set(subId, existing);
    return jsonRes(200, { plan_id: body.plan_id, links: [] });
  }

  if (parsed.pathname.endsWith('/cancel') && method === 'POST') {
    const subId = parsed.pathname.split('/')[4];
    const existing = mockSubscriptions.get(subId);
    if (existing) existing.status = 'CANCELLED';
    return new Response(null, { status: 204 });
  }

  if (parsed.pathname.match(/^\/v2\/checkout\/orders\/[^/]+$/) && method === 'GET') {
    const orderId = decodeURIComponent(parsed.pathname.split('/').pop()!);
    if (orderId === 'ORD_HOSTED_STARTER_1') {
      return jsonRes(200, {
        id: orderId,
        status: 'COMPLETED',
        payer: { payer_id: 'PAYER_HB_01', email_address: 'buyer@sentinel.demo' },
        purchase_units: [
          {
            custom_id: 'org_demo_sentinel',
            payments: {
              captures: [
                {
                  id: 'CAP_HOSTED_STARTER_1',
                  status: 'COMPLETED',
                  custom_id: 'org_demo_sentinel',
                  create_time: new Date().toISOString(),
                  amount: { value: '39.00', currency_code: 'USD' },
                },
              ],
            },
          },
        ],
      });
    }
    if (orderId === 'ORD_HOSTED_PENDING_1') {
      return jsonRes(200, {
        id: orderId,
        status: 'APPROVED',
        purchase_units: [
          {
            custom_id: 'org_demo_sentinel',
            amount: { value: '129.00', currency_code: 'USD' },
          },
        ],
      });
    }
    return jsonRes(404, { message: `Order ${orderId} not found` });
  }

  if (parsed.pathname.match(/^\/v2\/payments\/captures\/[^/]+$/) && method === 'GET') {
    const capId = decodeURIComponent(parsed.pathname.split('/').pop()!);
    if (capId === 'CAP_HOSTED_PRO_ANNUAL_1') {
      return jsonRes(200, {
        id: capId,
        status: 'COMPLETED',
        custom_id: 'org_demo_sentinel',
        create_time: new Date().toISOString(),
        amount: { value: '1290.00', currency_code: 'USD' },
        supplementary_data: { related_ids: { order_id: 'ORD_HOSTED_PRO_ANNUAL_1' } },
      });
    }
    return jsonRes(404, { message: `Capture ${capId} not found` });
  }

  if (parsed.pathname === '/v1/notifications/verify-webhook-signature' && method === 'POST') {
    const sig = String(body.transmission_sig || '');
    const status = sig === 'VALID_PAYPAL_SIG' ? 'SUCCESS' : 'FAILURE';
    return jsonRes(200, { verification_status: status });
  }

  return jsonRes(404, { message: `Mocked PayPal route not found: ${method} ${parsed.pathname}` });
}) as typeof fetch;
