import { loadScript, type PayPalNamespace } from '@paypal/paypal-js';

let cachedKey: string | null = null;
let paypalPromise: Promise<PayPalNamespace | null> | null = null;

export function resetPayPalClientCache(): void {
  cachedKey = null;
  paypalPromise = null;
}

export async function getPayPalClient(input: {
  clientId: string;
  environment?: 'sandbox' | 'production';
  currency?: string;
}): Promise<PayPalNamespace | null> {
  if (typeof window === 'undefined') return null;
  const clientId = input.clientId.trim();
  if (!clientId) return null;
  const env = input.environment === 'production' ? 'production' : 'sandbox';
  const currency = (input.currency || 'USD').trim().toUpperCase() || 'USD';
  const key = `${clientId}:${env}:${currency}:subscription`;

  if (!paypalPromise || cachedKey !== key) {
    cachedKey = key;
    paypalPromise = loadScript({
      clientId,
      environment: env,
      vault: true,
      intent: 'subscription',
      currency,
      components: 'buttons',
      disableFunding: 'venmo',
    })
      .then((instance) => {
        if (!instance) {
          cachedKey = null;
          paypalPromise = null;
        }
        return instance;
      })
      .catch((err) => {
        cachedKey = null;
        paypalPromise = null;
        throw err instanceof Error
          ? err
          : new Error('PayPal JavaScript SDK failed to load in the browser.');
      });
  }

  return paypalPromise;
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
