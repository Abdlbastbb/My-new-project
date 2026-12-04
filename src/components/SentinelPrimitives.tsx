import type { ReactNode } from 'react';
import { X } from 'lucide-react';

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
          <p className="text-[11px] font-mono uppercase tracking-wider text-blue-400">
            {eyebrow}
          </p>
        )}
        <h2 className="font-display text-base lg:text-lg font-semibold text-slate-100 tracking-tight">
          {title}
        </h2>
        {description && (
          <p className="text-xs text-slate-400 leading-relaxed max-w-3xl">{description}</p>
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
  tone?: 'default' | 'emerald' | 'amber' | 'red' | 'blue' | 'cyan';
}) {
  const toneClass: Record<typeof tone, string> = {
    default: 'text-slate-50',
    emerald: 'text-emerald-400',
    amber: 'text-amber-400',
    red: 'text-red-400',
    blue: 'text-blue-400',
    cyan: 'text-cyan-300',
  };
  return (
    <div className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 flex flex-col justify-between gap-1.5">
      <p className="text-xs text-slate-400">{label}</p>
      <p className={`font-mono text-2xl font-semibold tabular-nums ${toneClass[tone]}`}>
        {value}
      </p>
      {hint && <p className="text-[11px] text-slate-500 tabular-nums">{hint}</p>}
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
      className={`bg-[#0D1322] border border-slate-800/80 rounded-lg overflow-hidden ${className}`}
    >
      {(title || headerRight) && (
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h3 className="font-display text-sm font-semibold text-slate-100">{title}</h3>
            )}
            {description && (
              <p className="text-xs text-slate-400 mt-0.5">{description}</p>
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
      className="flex items-center gap-1 overflow-x-auto border-b border-slate-800/80 pb-px"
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
            className={`px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap border-b-2 -mb-px ${
              active
                ? 'border-blue-500 text-blue-300 bg-[#0D1322]/70'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>{tab.label}</span>
            {typeof tab.count === 'number' && (
              <span
                className={`ml-1.5 font-mono text-[11px] tabular-nums ${
                  active ? 'text-blue-400' : 'text-slate-500'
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
      className="flex flex-wrap items-center gap-1 p-1 bg-[#0D1322] border border-slate-800/80 rounded-md"
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            aria-pressed={active}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              active ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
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
      <p className="text-sm font-medium text-slate-200">{title}</p>
      <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">{description}</p>
      {action && <div className="pt-1">{action}</div>}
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
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 bg-black/70 flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[#0A0F1D] border-l border-slate-800 h-full flex flex-col shadow-2xl">
        <div className="px-5 py-4 border-b border-slate-800 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="font-display text-base font-semibold text-slate-100 truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs font-mono text-slate-400 mt-0.5 truncate">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector drawer"
            className="p-1.5 text-slate-400 hover:text-white rounded-md hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-5">{children}</div>
      </div>
    </div>
  );
}
