import {
  initializePaddle,
  type Environments,
  type Paddle,
  type PaddleEventData,
} from '@paddle/paddle-js';

export interface PaddleCheckoutLaunchOptions {
  token: string;
  environment: Environments;
  transactionId: string;
  customerEmail?: string | null;
  successUrl?: string;
  onEvent?: (event: PaddleEventData) => void;
}

let cachedKey: string | null = null;
let paddlePromise: Promise<Paddle | undefined> | null = null;
let activeEventListener: ((event: PaddleEventData) => void) | null = null;

export function setPaddleEventListener(listener: ((event: PaddleEventData) => void) | null): void {
  activeEventListener = listener;
}

export async function getPaddleClient(input: {
  token: string;
  environment: Environments;
}): Promise<Paddle | undefined> {
  const token = input.token.trim();
  if (!token) return undefined;
  const key = `${input.environment}:${token}`;
  if (!paddlePromise || cachedKey !== key) {
    cachedKey = key;
    paddlePromise = initializePaddle({
      token,
      environment: input.environment,
      checkout: {
        settings: {
          displayMode: 'overlay',
          theme: 'light',
          locale: 'en',
        },
      },
      eventCallback: (event) => {
        if (activeEventListener) {
          activeEventListener(event);
        }
      },
    }).catch((err) => {
      cachedKey = null;
      paddlePromise = null;
      throw err;
    });
  }
  return paddlePromise;
}

export async function openPaddleOverlayCheckout(
  options: PaddleCheckoutLaunchOptions
): Promise<boolean> {
  setPaddleEventListener(options.onEvent ?? null);
  const paddle = await getPaddleClient({
    token: options.token,
    environment: options.environment,
  });
  if (!paddle) {
    return false;
  }

  paddle.Checkout.open({
    transactionId: options.transactionId,
    settings: {
      displayMode: 'overlay',
      theme: 'light',
      locale: 'en',
      allowLogout: false,
      ...(options.successUrl ? { successUrl: options.successUrl } : {}),
    },
    ...(options.customerEmail
      ? {
          customer: {
            email: options.customerEmail,
          },
        }
      : {}),
  });

  return true;
}
