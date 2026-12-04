import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { SentinelBrandLockup } from './SentinelBrand';
import { SNT_BTN_PRIMARY } from './SentinelPrimitives';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred in SENTINEL.',
    };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[var(--snt-bg-canvas)] text-[var(--snt-text-primary)] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded-md p-6 space-y-4">
            <SentinelBrandLockup size="sm" />
            <div className="flex items-center gap-2.5 text-[var(--snt-crit-text)] pt-1">
              <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
              <h1 className="font-display text-lg font-semibold text-[var(--snt-text-primary)]">
                Control Plane Recovery
              </h1>
            </div>
            <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
              SENTINEL encountered an unexpected runtime or permission error while synchronizing
              workspace state.
            </p>
            <pre className="text-xs font-mono bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm p-3 text-[var(--snt-text-secondary)] overflow-x-auto max-h-40">
              {this.state.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className={SNT_BTN_PRIMARY}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reload Control Plane</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
