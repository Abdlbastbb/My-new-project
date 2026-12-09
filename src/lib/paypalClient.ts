import { loadScript, type PayPalNamespace } from '@paypal/paypal-js';
import {
  isValidPayPalHostedButtonId,
  resolvePayPalHostedCheckoutDestination,
} from './paypalHostedButtons';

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

function isRunningInsideIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function buildPayPalDirectCheckoutAnchor(input: {
  doc: Document;
  checkoutUrl: string;
  hostedButtonId: string;
  embeddedInIframe?: boolean;
}): HTMLAnchorElement {
  const { doc, checkoutUrl, hostedButtonId } = input;
  const embedded = input.embeddedInIframe ?? isRunningInsideIframe();

  const link = doc.createElement('a');
  link.href = checkoutUrl;
  link.target = embedded ? '_blank' : '_top';
  if (embedded) {
    link.rel = 'noopener noreferrer';
  }
  link.setAttribute('aria-label', 'PayPal');
  link.setAttribute('data-testid', 'paypal-direct-checkout-link');
  link.setAttribute('data-hosted-button-id', hostedButtonId);
  link.className =
    'flex w-full items-center justify-center gap-1.5 rounded bg-[#ffc439] hover:bg-[#f2ba36] active:bg-[#e5ae2d] text-[#003087] text-[15px] font-bold h-[42px] px-4 transition-colors no-underline shadow-xs cursor-pointer select-none';

  const svgNs = 'http://www.w3.org/2000/svg';
  const icon = doc.createElementNS(svgNs, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('class', 'w-[18px] h-[18px] shrink-0');

  const pathPrimary = doc.createElementNS(svgNs, 'path');
  pathPrimary.setAttribute('fill', '#003087');
  pathPrimary.setAttribute(
    'd',
    'M7.076 21.337H2.47a.641.641 0 0 1-.633-.74L4.944 3.72a.77.77 0 0 1 .76-.65h6.556c2.838 0 4.84 1.333 4.353 4.187-.477 2.8-2.345 4.357-5.182 4.357H8.838a.77.77 0 0 0-.76.65l-.994 5.955-.008 3.118Z'
  );

  const pathAccent = doc.createElementNS(svgNs, 'path');
  pathAccent.setAttribute('fill', '#0070BA');
  pathAccent.setAttribute(
    'd',
    'M18.926 7.405c-.55 2.98-2.464 4.74-5.483 4.74h-2.42a.77.77 0 0 0-.76.65l-1.08 6.473-.312 1.869h3.124a.641.641 0 0 0 .633-.54l.516-3.09a.641.641 0 0 1 .633-.54h1.367c2.495 0 4.287-1.158 4.863-3.952.387-1.872.078-3.368-1.081-4.61Z'
  );

  icon.appendChild(pathPrimary);
  icon.appendChild(pathAccent);

  const labelWrapper = doc.createElement('span');
  labelWrapper.className = 'inline-flex items-baseline tracking-tight leading-none font-bold';

  const paySpan = doc.createElement('span');
  paySpan.className = 'text-[#003087] italic font-extrabold';
  paySpan.textContent = 'Pay';

  const palSpan = doc.createElement('span');
  palSpan.className = 'text-[#0070ba] italic font-extrabold';
  palSpan.textContent = 'Pal';

  labelWrapper.appendChild(paySpan);
  labelWrapper.appendChild(palSpan);

  link.appendChild(icon);
  link.appendChild(labelWrapper);
  return link;
}

function lockElementHidden(el: Element | null): void {
  if (!(el instanceof HTMLElement)) return;
  if (!el.hasAttribute('hidden')) {
    el.setAttribute('hidden', '');
  }
  if (el.getAttribute('aria-hidden') !== 'true') {
    el.setAttribute('aria-hidden', 'true');
  }
  if (!el.inert) {
    el.inert = true;
  }
  if (!el.classList.contains('hidden!')) {
    el.classList.add('hidden!');
  }
  if (el.classList.contains('visible')) {
    el.classList.remove('visible');
  }
}

export function applyDirectPayPalCheckoutLink(input: {
  container: HTMLElement;
  hostedButtonId: string;
  environment?: 'sandbox' | 'production';
  embeddedInIframe?: boolean;
}): { checkoutUrl: string } {
  const { container, environment } = input;
  const hostedButtonId = input.hostedButtonId.trim().toUpperCase();
  const doc = container.ownerDocument;

  const existingLink = container.querySelector('[data-testid="paypal-direct-checkout-link"]');
  if (existingLink) {
    existingLink.remove();
  }

  const formEl = container.querySelector('form');
  const renderedFormAction = formEl?.getAttribute('action') ?? null;

  const checkoutUrl = resolvePayPalHostedCheckoutDestination({
    hostedButtonId,
    environment,
    renderedFormAction,
  });

  // Hide the failing embedded Smart Button SDK container without removing it from the DOM,
  // because PayPal's HostedButtons.render expects #js-sdk-container-<id> to remain mounted
  // while its unawaited inner SDK render resolves. Leave <form> and #checkout-button untouched.
  const sdkButtonContainer =
    container.querySelector(`#js-sdk-container-${hostedButtonId}`) ??
    container.querySelector('.js-sdk-container');
  lockElementHidden(sdkButtonContainer);

  // Also lock #generic-error ("Something went wrong. Contact the merchant for help.") hidden
  // so unawaited PayPal inner SDK render callbacks cannot expose it above our working buttons.
  const genericErrorEl = container.querySelector('#generic-error');
  lockElementHidden(genericErrorEl);

  const directLink = buildPayPalDirectCheckoutAnchor({
    doc,
    checkoutUrl,
    hostedButtonId,
    embeddedInIframe: input.embeddedInIframe,
  });

  if (sdkButtonContainer && sdkButtonContainer.parentElement) {
    sdkButtonContainer.parentElement.insertBefore(directLink, sdkButtonContainer);
  } else if (formEl) {
    formEl.insertBefore(directLink, formEl.firstChild);
  } else {
    container.appendChild(directLink);
  }

  return { checkoutUrl };
}

export async function renderPayPalHostedButton(
  options: RenderPayPalHostedButtonOptions
): Promise<{ destroy: () => void }> {
  const hostedButtonId = options.hostedButtonId.trim().toUpperCase();
  if (!isValidPayPalHostedButtonId(hostedButtonId)) {
    throw new Error('A valid PayPal Hosted Button ID is required to render PayPal checkout.');
  }

  let destroyed = false;
  let observer: MutationObserver | null = null;

  const paypal = await getPayPalHostedButtonsClient({
    clientId: options.clientId,
    environment: options.environment,
    currency: options.currency,
  });

  if (destroyed) {
    return { destroy: () => {} };
  }

  if (!paypal || typeof paypal.HostedButtons !== 'function') {
    throw new Error(
      'PayPal HostedButtons component is unavailable from the loaded PayPal SDK.'
    );
  }

  options.container.replaceChildren();
  const hostedButton = paypal.HostedButtons({ hostedButtonId });
  await hostedButton.render(options.container);

  if (destroyed) {
    options.container.replaceChildren();
    return { destroy: () => {} };
  }

  applyDirectPayPalCheckoutLink({
    container: options.container,
    hostedButtonId,
    environment: options.environment,
  });

  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      if (destroyed) return;
      lockElementHidden(
        options.container.querySelector(`#js-sdk-container-${hostedButtonId}`) ??
          options.container.querySelector('.js-sdk-container')
      );
      lockElementHidden(options.container.querySelector('#generic-error'));
    });
    observer.observe(options.container, {
      attributes: true,
      attributeFilter: ['class', 'hidden', 'aria-hidden'],
      childList: true,
      subtree: true,
    });
  }

  return {
    destroy: () => {
      destroyed = true;
      observer?.disconnect();
      observer = null;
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
