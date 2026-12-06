import { loadScript, type PayPalNamespace } from '@paypal/paypal-js';

export interface PayPalHostedButtonsInstance {
  render: (container: string | HTMLElement) => Promise<void>;
}

export interface PayPalNamespaceWithHostedButtons extends PayPalNamespace {
  HostedButtons?: (options: { hostedButtonId: string }) => PayPalHostedButtonsInstance;
}

export type PayPalSdkComponentMode = 'subscription' | 'hosted-buttons';

export interface PayPalSdkDomScriptInfo {
  src: string;
}

export type PayPalSdkLoadAction =
  | 'reuse_cached_promise'
  | 'reuse_existing_global'
  | 'load_new_script'
  | 'replace_incompatible_script';

export function decidePayPalSdkLoadAction(input: {
  requestedKey: string;
  cachedKey: string | null;
  hasInFlightPromise: boolean;
  existingDomScripts: PayPalSdkDomScriptInfo[];
  hasButtonsGlobal: boolean;
  hasHostedButtonsGlobal: boolean;
  mode: PayPalSdkComponentMode;
  clientId: string;
}): PayPalSdkLoadAction {
  if (input.hasInFlightPromise && input.cachedKey === input.requestedKey) {
    return 'reuse_cached_promise';
  }

  const requiredGlobalReady =
    input.mode === 'hosted-buttons' ? input.hasHostedButtonsGlobal : input.hasButtonsGlobal;

  const hasMatchingClientScript = input.existingDomScripts.some((s) => {
    try {
      const parsed = new URL(s.src, 'https://www.paypal.com');
      return parsed.searchParams.get('client-id') === input.clientId;
    } catch {
      return s.src.includes(`client-id=${input.clientId}`);
    }
  });

  if (requiredGlobalReady && hasMatchingClientScript) {
    return 'reuse_existing_global';
  }

  if (input.existingDomScripts.length > 0) {
    return 'replace_incompatible_script';
  }

  return 'load_new_script';
}

let cachedKey: string | null = null;
let paypalPromise: Promise<PayPalNamespaceWithHostedButtons | null> | null = null;

export function resetPayPalClientCache(): void {
  cachedKey = null;
  paypalPromise = null;
}

function getExistingPayPalSdkScripts(): HTMLScriptElement[] {
  if (typeof document === 'undefined') return [];
  return Array.from(document.querySelectorAll<HTMLScriptElement>('script[src*="paypal.com/sdk/js"]'));
}

function cleanupExistingPayPalSdkScripts(exceptUrl?: string): void {
  if (typeof document === 'undefined') return;
  for (const script of getExistingPayPalSdkScripts()) {
    if (!exceptUrl || script.src !== exceptUrl) {
      script.remove();
    }
  }
}

export async function getPayPalClient(input: {
  clientId: string;
  environment?: 'sandbox' | 'production';
  currency?: string;
}): Promise<PayPalNamespaceWithHostedButtons | null> {
  if (typeof window === 'undefined') return null;
  const clientId = input.clientId.trim();
  if (!clientId) return null;
  const env = input.environment === 'production' ? 'production' : 'sandbox';
  const currency = (input.currency || 'USD').trim().toUpperCase() || 'USD';
  const key = `${clientId}:${env}:${currency}:subscription`;

  const existingScripts = getExistingPayPalSdkScripts();
  const winPaypal = window.paypal as PayPalNamespaceWithHostedButtons | null | undefined;
  const action = decidePayPalSdkLoadAction({
    requestedKey: key,
    cachedKey,
    hasInFlightPromise: Boolean(paypalPromise),
    existingDomScripts: existingScripts.map((s) => ({ src: s.src })),
    hasButtonsGlobal: typeof winPaypal?.Buttons === 'function',
    hasHostedButtonsGlobal: typeof winPaypal?.HostedButtons === 'function',
    mode: 'subscription',
    clientId,
  });

  if (action === 'reuse_cached_promise' && paypalPromise) {
    return paypalPromise;
  }
  if (action === 'reuse_existing_global' && winPaypal) {
    return winPaypal;
  }
  if (action === 'replace_incompatible_script') {
    cleanupExistingPayPalSdkScripts();
  }

  cachedKey = key;
  paypalPromise = loadScript({
    clientId,
    environment: env,
    vault: true,
    intent: 'subscription',
    currency,
    components: 'buttons,hosted-buttons',
    disableFunding: 'venmo',
  })
    .then((instance) => {
      if (!instance) {
        cachedKey = null;
        paypalPromise = null;
      }
      return instance as PayPalNamespaceWithHostedButtons | null;
    })
    .catch((err) => {
      cachedKey = null;
      paypalPromise = null;
      throw err instanceof Error
        ? err
        : new Error('PayPal JavaScript SDK failed to load in the browser.');
    });

  return paypalPromise;
}

export async function getPayPalHostedButtonsClient(input: {
  clientId: string;
  environment?: 'sandbox' | 'production';
  currency?: string;
}): Promise<PayPalNamespaceWithHostedButtons | null> {
  if (typeof window === 'undefined') return null;
  const clientId = input.clientId.trim();
  if (!clientId) return null;
  const env = input.environment === 'production' ? 'production' : 'sandbox';
  const currency = (input.currency || 'USD').trim().toUpperCase() || 'USD';
  const key = `${clientId}:${env}:${currency}:hosted-buttons`;

  const existingScripts = getExistingPayPalSdkScripts();
  const winPaypal = window.paypal as PayPalNamespaceWithHostedButtons | null | undefined;
  const action = decidePayPalSdkLoadAction({
    requestedKey: key,
    cachedKey,
    hasInFlightPromise: Boolean(paypalPromise),
    existingDomScripts: existingScripts.map((s) => ({ src: s.src })),
    hasButtonsGlobal: typeof winPaypal?.Buttons === 'function',
    hasHostedButtonsGlobal: typeof winPaypal?.HostedButtons === 'function',
    mode: 'hosted-buttons',
    clientId,
  });

  if (action === 'reuse_cached_promise' && paypalPromise) {
    return paypalPromise;
  }
  if (action === 'reuse_existing_global' && winPaypal) {
    return winPaypal;
  }
  if (action === 'replace_incompatible_script') {
    cleanupExistingPayPalSdkScripts();
  }

  cachedKey = key;
  paypalPromise = loadScript({
    clientId,
    environment: env,
    currency,
    components: 'hosted-buttons',
  })
    .then((instance) => {
      if (!instance) {
        cachedKey = null;
        paypalPromise = null;
      }
      return instance as PayPalNamespaceWithHostedButtons | null;
    })
    .catch((err) => {
      cachedKey = null;
      paypalPromise = null;
      throw err instanceof Error
        ? err
        : new Error('PayPal Hosted Buttons SDK failed to load in the browser.');
    });

  return paypalPromise;
}

export interface RenderPayPalHostedButtonOptions {
  container: HTMLElement;
  hostedButtonId: string;
  clientId: string;
  environment?: 'sandbox' | 'production';
  currency?: string;
}

export async function renderPayPalHostedButton(
  options: RenderPayPalHostedButtonOptions
): Promise<{ destroy: () => void }> {
  const hostedButtonId = options.hostedButtonId.trim();
  if (!hostedButtonId) {
    throw new Error('Hosted Button ID is required to render PayPal checkout.');
  }

  const paypal = await getPayPalHostedButtonsClient({
    clientId: options.clientId,
    environment: options.environment,
    currency: options.currency,
  });

  if (!paypal || typeof paypal.HostedButtons !== 'function') {
    throw new Error(
      'PayPal HostedButtons component is unavailable from the loaded PayPal SDK.'
    );
  }

  options.container.replaceChildren();
  const hostedButton = paypal.HostedButtons({ hostedButtonId });
  await hostedButton.render(options.container);

  return {
    destroy: () => {
      options.container.replaceChildren();
    },
  };
}

export interface RenderPayPalSubscriptionButtonsOptions {
  container: HTMLElement;
  clientId: string;
  environment?: 'sandbox' | 'production';
  currency?: string;
  createSubscription: () => Promise<string>;
  onApprove: (subscriptionId: string) => Promise<void> | void;
  onCancel?: () => void;
  onError?: (error: Error) => void;
}

export async function renderPayPalSubscriptionButtons(
  options: RenderPayPalSubscriptionButtonsOptions
): Promise<{ close: () => Promise<void> }> {
  const paypal = await getPayPalClient({
    clientId: options.clientId,
    environment: options.environment,
    currency: options.currency,
  });
  if (!paypal || !paypal.Buttons) {
    throw new Error('PayPal Subscriptions button component is unavailable.');
  }

  options.container.innerHTML = '';

  const buttons = paypal.Buttons({
    style: {
      layout: 'vertical',
      color: 'black',
      shape: 'rect',
      label: 'subscribe',
      height: 44,
    },
    createSubscription: async () => {
      const subscriptionId = await options.createSubscription();
      if (!subscriptionId || !subscriptionId.trim()) {
        throw new Error('Server did not return a valid PayPal subscription ID.');
      }
      return subscriptionId.trim();
    },
    onApprove: async (data) => {
      const subscriptionId =
        typeof data.subscriptionID === 'string' ? data.subscriptionID.trim() : '';
      if (!subscriptionId) {
        throw new Error('PayPal approval callback did not return a subscriptionID.');
      }
      await options.onApprove(subscriptionId);
    },
    onCancel: () => {
      options.onCancel?.();
    },
    onError: (err) => {
      const normalized =
        err instanceof Error
          ? err
          : new Error(
              typeof err === 'string'
                ? err
                : 'PayPal Subscription Checkout encountered an error.'
            );
      options.onError?.(normalized);
    },
  });

  if (buttons.isEligible && !buttons.isEligible()) {
    throw new Error('PayPal Subscriptions checkout button is not eligible in this browser.');
  }

  await buttons.render(options.container);

  return {
    close: async () => {
      try {
        await buttons.close?.();
      } catch {
        // Ignore teardown errors when modal unmounts
      }
    },
  };
}
