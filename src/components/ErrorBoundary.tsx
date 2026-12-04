import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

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
        <div className="min-h-screen bg-[#070B14] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#0D1322] border border-slate-800 rounded-lg p-6 space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h1 className="text-lg font-semibold text-slate-100">Control Plane Recovery</h1>
            </div>
            <p className="text-sm text-slate-400 leading-relaxed">
              SENTINEL encountered an unexpected runtime or permission error while syncing workspace
              state.
            </p>
            <pre className="text-xs font-mono bg-[#070B14] border border-slate-800 rounded p-3 text-slate-300 overflow-x-auto max-h-40">
              {this.state.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reload Control Center
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
