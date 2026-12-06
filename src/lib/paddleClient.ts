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

export function resetPaddleClientCache(): void {
  cachedKey = null;
  paddlePromise = null;
}

export async function getPaddleClient(input: {
  token: string;
  environment: Environments;
}): Promise<Paddle | undefined> {
  if (typeof window === 'undefined') return undefined;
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
          theme: 'dark',
          locale: 'en',
        },
      },
      eventCallback: (event) => {
        if (activeEventListener) {
          activeEventListener(event);
        }
      },
    })
      .then((instance) => {
        if (!instance) {
          cachedKey = null;
          paddlePromise = null;
        }
        return instance;
      })
      .catch((err) => {
        cachedKey = null;
        paddlePromise = null;
        throw err instanceof Error
          ? err
          : new Error('Paddle.js failed to initialize in the browser.');
      });
  }
  return paddlePromise;
}

export async function openPaddleOverlayCheckout(
  options: PaddleCheckoutLaunchOptions
): Promise<boolean> {
  const token = options.token.trim();
  const transactionId = options.transactionId.trim();
  if (!token) {
    throw new Error('Paddle client-side token is missing.');
  }
  if (!transactionId.startsWith('txn_')) {
    throw new Error('Invalid Paddle transaction ID; expected a txn_ identifier.');
  }

  setPaddleEventListener(options.onEvent ?? null);
  const paddle = await getPaddleClient({
    token,
    environment: options.environment,
  });
  if (!paddle) {
    return false;
  }

  paddle.Checkout.open({
    transactionId,
    settings: {
      displayMode: 'overlay',
      theme: 'dark',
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
