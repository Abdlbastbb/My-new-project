import { useEffect, useRef, useState } from 'react';
import { renderPayPalHostedButton } from '../lib/paypalClient';
import {
  HOSTED_BUTTON_SERVER_VERIFICATION_NOTICE,
  type PayPalHostedButtonSpec,
} from '../lib/paypalHostedButtons';

export interface PayPalHostedButtonPanelProps {
  spec: PayPalHostedButtonSpec;
  clientId: string | null;
  clientIdMismatchError?: string | null;
  environment: 'sandbox' | 'production';
  variant: 'light' | 'theme';
  onClearSelection?: () => void;
}

export function PayPalHostedButtonPanel({
  spec,
  clientId,
  clientIdMismatchError,
  environment,
  variant,
  onClearSelection,
}: PayPalHostedButtonPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(() =>
    clientId ? 'loading' : 'idle'
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.replaceChildren();
    setErrorMessage(null);

    if (!clientId) {
      setStatus('idle');
      return;
    }

    let cancelled = false;
    let handle: { destroy: () => void } | undefined;
    setStatus('loading');

    renderPayPalHostedButton({
      container,
      hostedButtonId: spec.hostedButtonId,
      clientId,
      environment,
      currency: 'USD',
    })
      .then((rendered) => {
        if (cancelled) {
          rendered.destroy();
          return;
        }
        handle = rendered;
        setStatus('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus('error');
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Unable to load PayPal Hosted Button in this browser.'
        );
      });

    return () => {
      cancelled = true;
      handle?.destroy();
      container.replaceChildren();
    };
  }, [spec.hostedButtonId, clientId, environment]);

  const isLight = variant === 'light';

  return (
    <div
      data-testid="paypal-hosted-button-panel"
      data-hosted-button-id={spec.hostedButtonId}
      data-plan-id={spec.planId}
      data-cadence={spec.cadence}
      className={
        isLight
          ? 'rounded-md border border-neutral-300 bg-neutral-50 p-3.5 space-y-3 text-left'
          : 'rounded-md border border-[var(--snt-border-strong)] bg-[var(--snt-bg-surface)] p-3.5 space-y-3 text-left'
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <p
            className={`text-[11px] font-mono uppercase tracking-wider ${
              isLight ? 'text-neutral-500' : 'text-[var(--snt-text-muted)]'
            }`}
          >
            Selected Plan · PayPal Hosted Button
          </p>
          <p
            className={`text-xs font-semibold ${
              isLight ? 'text-neutral-950' : 'text-[var(--snt-text-primary)]'
            }`}
          >
            {spec.planLabel} — {spec.priceLabel}
          </p>
          <p
            className={`text-[11px] font-mono ${
              isLight ? 'text-neutral-600' : 'text-[var(--snt-text-secondary)]'
            }`}
          >
            Button ID: {spec.hostedButtonId}
          </p>
        </div>

        {onClearSelection && (
          <button
            type="button"
            onClick={onClearSelection}
            className={`text-[11px] font-medium underline underline-offset-2 shrink-0 cursor-pointer ${
              isLight
                ? 'text-neutral-600 hover:text-neutral-950'
                : 'text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)]'
            }`}
          >
            Change
          </button>
        )}
      </div>

      {clientIdMismatchError ? (
        <div
          role="alert"
          className={`rounded border px-3 py-2.5 text-[11px] leading-relaxed ${
            isLight
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-[var(--snt-crit-border)] bg-[var(--snt-crit-bg)] text-[var(--snt-crit-text)]'
          }`}
        >
          {clientIdMismatchError}
        </div>
      ) : !clientId ? (
        <div
          className={`rounded border px-3 py-2.5 text-[11px] leading-relaxed ${
            isLight
              ? 'border-neutral-200 bg-white text-neutral-700'
              : 'border-[var(--snt-border)] bg-[var(--snt-bg-inset)] text-[var(--snt-text-secondary)]'
          }`}
        >
          PayPal Hosted Button <span className="font-mono font-medium">{spec.hostedButtonId}</span>{' '}
          is selected for {spec.planLabel} ({spec.priceLabel}). Configure{' '}
          <span className="font-mono">VITE_PAYPAL_CLIENT_ID</span> or server{' '}
          <span className="font-mono">PAYPAL_CLIENT_ID</span> to render live PayPal checkout buttons.
        </div>
      ) : (
        <div className="space-y-2">
          {status === 'loading' && (
            <div
              className={`rounded border px-3 py-2.5 text-[11px] font-mono text-center ${
                isLight
                  ? 'border-neutral-200 bg-white text-neutral-600'
                  : 'border-[var(--snt-border)] bg-[var(--snt-bg-inset)] text-[var(--snt-text-secondary)]'
              }`}
            >
              Loading PayPal Hosted Button ({spec.hostedButtonId})...
            </div>
          )}

          <div
            ref={containerRef}
            id={`paypal-container-${spec.hostedButtonId}`}
            data-testid={`paypal-hosted-container-${spec.hostedButtonId}`}
            className={status === 'error' ? 'hidden' : 'min-h-[42px]'}
          />

          {status === 'error' && errorMessage && (
            <div
              role="alert"
              className={`rounded border px-3 py-2 text-[11px] leading-relaxed ${
                isLight
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : 'border-[var(--snt-crit-border)] bg-[var(--snt-crit-bg)] text-[var(--snt-crit-text)]'
              }`}
            >
              {errorMessage}
            </div>
          )}
        </div>
      )}

      <p
        className={`text-[11px] leading-relaxed ${
          isLight ? 'text-neutral-600' : 'text-[var(--snt-text-muted)]'
        }`}
      >
        {HOSTED_BUTTON_SERVER_VERIFICATION_NOTICE}
      </p>
    </div>
  );
}
