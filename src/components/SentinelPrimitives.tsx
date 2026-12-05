import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Lock,
  ShieldAlert,
  X,
} from 'lucide-react';

export const SNT_INPUT_CLASS =
  'w-full px-3 py-2 text-xs bg-[var(--snt-bg-inset)] border border-[var(--snt-border-strong)] rounded-md text-[var(--snt-text-primary)] placeholder:text-[var(--snt-text-muted)] focus:outline-none focus:border-[var(--snt-text-primary)] transition-colors';

export const SNT_SELECT_CLASS =
  'px-3 py-2 text-xs bg-[var(--snt-bg-inset)] border border-[var(--snt-border-strong)] rounded-md text-[var(--snt-text-primary)] focus:outline-none focus:border-[var(--snt-text-primary)] transition-colors';

export const SNT_BTN_PRIMARY =
  'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[var(--snt-accent-bg)] hover:bg-[var(--snt-accent-hover)] text-[var(--snt-accent-fg)] rounded-md transition-colors disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed';

export const SNT_BTN_SECONDARY =
  'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[var(--snt-bg-elevated)] hover:bg-[var(--snt-bg-hover)] border border-[var(--snt-border-strong)] text-[var(--snt-text-primary)] rounded-md transition-colors disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed';

export const SNT_BTN_GHOST =
  'inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] hover:bg-[var(--snt-bg-hover)] rounded-md transition-colors disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed';

export const SNT_BTN_CRITICAL =
  'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[var(--snt-crit-bg)] hover:opacity-90 border border-[var(--snt-crit-border)] text-[var(--snt-crit-text)] rounded-md transition-colors disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed';

export const SNT_BTN_WARNING =
  'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[var(--snt-warn-bg)] hover:opacity-90 border border-[var(--snt-warn-border)] text-[var(--snt-warn-text)] rounded-md transition-colors disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed';

export const SNT_BTN_NOMINAL =
  'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[var(--snt-bg-elevated)] hover:bg-[var(--snt-bg-hover)] border border-[var(--snt-border-strong)] text-[var(--snt-text-primary)] rounded-md transition-colors disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed';

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-1">
      <div className="space-y-1 min-w-0">
        {eyebrow && (
          <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--snt-text-muted)]">
            {eyebrow}
          </p>
        )}
        <h2 className="font-display text-lg lg:text-xl font-semibold text-[var(--snt-text-primary)] tracking-tight">
          {title}
        </h2>
        {description && (
          <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed max-w-3xl">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function MetricTile({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?:
    | 'default'
    | 'nominal'
    | 'warning'
    | 'critical'
    | 'emerald'
    | 'amber'
    | 'red'
    | 'blue'
    | 'cyan';
}) {
  const resolveColor = (): string => {
    switch (tone) {
      case 'critical':
      case 'red':
        return 'text-[var(--snt-crit-text)]';
      case 'warning':
      case 'amber':
        return 'text-[var(--snt-warn-text)]';
      case 'nominal':
      case 'emerald':
        return 'text-[var(--snt-ok-text)]';
      default:
        return 'text-[var(--snt-text-primary)]';
    }
  };

  return (
    <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-4 flex flex-col justify-between gap-1.5">
      <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--snt-text-muted)]">
        {label}
      </p>
      <p className={`font-mono text-2xl font-semibold tabular-nums tracking-tight ${resolveColor()}`}>
        {value}
      </p>
      {hint && (
        <p className="text-[11px] text-[var(--snt-text-secondary)] tabular-nums truncate">
          {hint}
        </p>
      )}
    </div>
  );
}

export function SurfacePanel({
  title,
  description,
  headerRight,
  children,
  padded = true,
  className = '',
}: {
  title?: string;
  description?: string;
  headerRight?: ReactNode;
  children: ReactNode;
  padded?: boolean;
  className?: string;
}) {
  return (
    <section
      className={`bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md overflow-hidden ${className}`}
    >
      {(title || headerRight) && (
        <div className="px-5 py-3.5 border-b border-[var(--snt-border)] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)] tracking-tight">
                {title}
              </h3>
            )}
            {description && (
              <p className="text-xs text-[var(--snt-text-secondary)] mt-0.5 leading-relaxed">
                {description}
              </p>
            )}
          </div>
          {headerRight && <div className="flex items-center gap-2 shrink-0">{headerRight}</div>}
        </div>
      )}
      <div className={padded ? 'p-5' : ''}>{children}</div>
    </section>
  );
}

export function SegmentedTabs<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel = 'Section views',
}: {
  tabs: Array<{ id: T; label: string; count?: number }>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="flex items-center gap-1 overflow-x-auto border-b border-[var(--snt-border)] pb-px"
    >
      {tabs.map((tab) => {
        const active = value === tab.id;
        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={`px-3.5 py-2.5 text-xs font-medium transition-colors whitespace-nowrap border-b-2 -mb-px cursor-pointer ${
              active
                ? 'border-[var(--snt-text-primary)] text-[var(--snt-text-primary)]'
                : 'border-transparent text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)]'
            }`}
          >
            <span>{tab.label}</span>
            {typeof tab.count === 'number' && (
              <span
                className={`ml-1.5 font-mono text-[11px] tabular-nums ${
                  active ? 'text-[var(--snt-text-primary)]' : 'text-[var(--snt-text-muted)]'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function FilterButtonGroup<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: Array<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex flex-wrap items-center gap-1 p-1 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md"
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            aria-pressed={active}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
              active
                ? 'bg-[var(--snt-accent-bg)] text-[var(--snt-accent-fg)]'
                : 'text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="p-10 text-center space-y-3">
      <p className="text-sm font-medium text-[var(--snt-text-primary)]">{title}</p>
      <p className="text-xs text-[var(--snt-text-muted)] max-w-md mx-auto leading-relaxed">
        {description}
      </p>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

export function InlineNotice({
  tone = 'info',
  title,
  children,
  onDismiss,
}: {
  tone?: 'info' | 'success' | 'warning' | 'error';
  title?: string;
  children: ReactNode;
  onDismiss?: () => void;
}) {
  const styles = {
    info: {
      wrap: 'bg-[var(--snt-bg-elevated)] border-[var(--snt-border-strong)] text-[var(--snt-text-primary)]',
      icon: Info,
    },
    success: {
      wrap: 'bg-[var(--snt-ok-bg)] border-[var(--snt-ok-border)] text-[var(--snt-ok-text)]',
      icon: CheckCircle2,
    },
    warning: {
      wrap: 'bg-[var(--snt-warn-bg)] border-[var(--snt-warn-border)] text-[var(--snt-warn-text)]',
      icon: AlertTriangle,
    },
    error: {
      wrap: 'bg-[var(--snt-crit-bg)] border-[var(--snt-crit-border)] text-[var(--snt-crit-text)]',
      icon: ShieldAlert,
    },
  }[tone];

  const Icon = styles.icon;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-md border px-4 py-3 text-xs flex items-start justify-between gap-3 ${styles.wrap}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-0.5 min-w-0">
          {title && <p className="font-semibold">{title}</p>}
          <div className="leading-relaxed">{children}</div>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="underline text-[11px] shrink-0 opacity-80 hover:opacity-100 cursor-pointer"
        >
          Dismiss
        </button>
      )}
    </div>
  );
}

export function PermissionDeniedNotice({
  requiredRole,
  currentRole,
  context,
}: {
  requiredRole: string;
  currentRole: string;
  context: string;
}) {
  return (
    <div className="bg-[var(--snt-bg-elevated)] border border-[var(--snt-border)] rounded-md px-4 py-3 flex items-center gap-2.5 text-xs text-[var(--snt-text-secondary)]">
      <Lock className="w-4 h-4 text-[var(--snt-warn-text)] shrink-0" aria-hidden="true" />
      <span>
        Restricted capability ({context}): current role{' '}
        <span className="font-mono text-[var(--snt-text-primary)]">{currentRole}</span> is read-only;
        requires <span className="font-mono text-[var(--snt-text-primary)]">{requiredRole}</span>.
      </span>
    </div>
  );
}

export function CopyableCode({
  value,
  displayValue,
  label = 'Copy identifier',
}: {
  value: string;
  displayValue?: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in restricted contexts
    }
  };

  return (
    <span className="inline-flex items-center gap-1.5 max-w-full font-mono text-[11px] text-[var(--snt-text-secondary)]">
      <span className="truncate">{displayValue ?? value}</span>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={label}
        title={copied ? 'Copied' : label}
        className="p-1 rounded-sm text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] hover:bg-[var(--snt-bg-hover)] shrink-0 cursor-pointer"
      >
        {copied ? (
          <Check className="w-3 h-3 text-[var(--snt-ok-text)]" />
        ) : (
          <Copy className="w-3 h-3" />
        )}
      </button>
    </span>
  );
}

export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md divide-y divide-[var(--snt-border)]">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="px-5 py-4 flex items-center justify-between gap-4">
          <div className="space-y-2 flex-1 max-w-md">
            <div className="h-3 w-2/5 rounded-sm bg-[var(--snt-bg-elevated)]" />
            <div className="h-2.5 w-3/4 rounded-sm bg-[var(--snt-bg-inset)]" />
          </div>
          <div className="h-6 w-20 rounded-sm bg-[var(--snt-bg-elevated)]" />
        </div>
      ))}
    </div>
  );
}

export function ConfirmActionDialog({
  open,
  title,
  description,
  targetLabel,
  consequence,
  severity = 'warning',
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  targetLabel?: string;
  consequence?: string;
  severity?: 'warning' | 'critical';
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded-md max-w-md w-full p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldAlert
              className={`w-4 h-4 shrink-0 ${
                severity === 'critical'
                  ? 'text-[var(--snt-crit-text)]'
                  : 'text-[var(--snt-warn-text)]'
              }`}
              aria-hidden="true"
            />
            <h2
              id="confirm-dialog-title"
              className="font-display text-base font-semibold text-[var(--snt-text-primary)]"
            >
              {title}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="p-1 text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] rounded-sm cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p id="confirm-dialog-desc" className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
          {description}
        </p>

        {(targetLabel || consequence) && (
          <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm p-3 space-y-1.5 text-xs">
            {targetLabel && (
              <p className="font-mono text-[var(--snt-text-primary)] break-all">{targetLabel}</p>
            )}
            {consequence && (
              <p className="text-[11px] text-[var(--snt-text-muted)] leading-relaxed">
                {consequence}
              </p>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--snt-border)]">
          <button type="button" disabled={busy} onClick={onCancel} className={SNT_BTN_SECONDARY}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={severity === 'critical' ? SNT_BTN_CRITICAL : SNT_BTN_WARNING}
          >
            {busy ? 'Applying...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DetailDrawer({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 bg-black/75 flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[var(--snt-bg-canvas)] border-l border-[var(--snt-border-strong)] h-full flex flex-col">
        <div className="px-5 py-4 border-b border-[var(--snt-border)] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="font-display text-base font-semibold text-[var(--snt-text-primary)] truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs font-mono text-[var(--snt-text-muted)] mt-0.5 truncate">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector drawer"
            className="p-1.5 text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] rounded-sm hover:bg-[var(--snt-bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-5">{children}</div>
      </div>
    </div>
  );
}
