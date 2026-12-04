/**
 * SENTINEL Architectural Enforcement Mark
 * Represents two containment monoliths flanking an execution threshold aperture.
 * Pure geometric SVG (zero gradients, zero glows, adapts cleanly to light and dark surfaces).
 */
export function SentinelMark({
  size = 24,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Left and right containment boundary monoliths */}
      <rect x="3" y="3" width="3.5" height="18" fill="currentColor" />
      <rect x="17.5" y="3" width="3.5" height="18" fill="currentColor" />
      {/* Upper and lower authority lintels */}
      <rect x="8.5" y="3" width="7" height="3.5" fill="currentColor" />
      <rect x="8.5" y="17.5" width="7" height="3.5" fill="currentColor" />
      {/* Central enforcement gate bar */}
      <rect x="8.5" y="10.25" width="7" height="3.5" fill="currentColor" opacity="0.55" />
    </svg>
  );
}

export function SentinelBrandLockup({
  size = 'md',
  showWordmark = true,
}: {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
}) {
  const dims =
    size === 'sm'
      ? { box: 'w-6 h-6', icon: 16, text: 'text-xs' }
      : size === 'lg'
        ? { box: 'w-8 h-8', icon: 22, text: 'text-base' }
        : { box: 'w-7 h-7', icon: 18, text: 'text-sm' };

  return (
    <span className="inline-flex items-center gap-2.5 shrink-0 select-none">
      <span
        className={`${dims.box} rounded-sm border border-[var(--snt-border-strong)] bg-[var(--snt-bg-elevated)] text-[var(--snt-text-primary)] flex items-center justify-center shrink-0`}
      >
        <SentinelMark size={dims.icon} />
      </span>
      {showWordmark && (
        <span
          className={`font-display font-bold tracking-[0.14em] uppercase ${dims.text} text-[var(--snt-text-primary)] whitespace-nowrap`}
        >
          SENTINEL
        </span>
      )}
    </span>
  );
}
