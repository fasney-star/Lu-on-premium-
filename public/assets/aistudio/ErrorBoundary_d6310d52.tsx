import React from 'react';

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
    return { hasError: true, message: error?.message || 'Unexpected application error' };
  }

  componentDidCatch(error: Error) {
    console.error('Luxon Capital ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#080f1a] text-[#edf3fc] flex items-center justify-center p-6 font-sans">
          <div className="max-w-lg w-full rounded-2xl border border-rose-500/30 bg-[#0e1828] p-6">
            <div className="text-xs uppercase tracking-widest text-rose-400 font-semibold">
              Luxon Capital · Protection Système
            </div>
            <h1 className="text-xl font-bold mt-2">Une erreur est survenue</h1>
            <p className="text-sm text-slate-300 mt-2">
              Tes données locales restent protégées. Recharge l’application ou vérifie la connexion cloud.
            </p>
            <pre className="mt-4 text-xs bg-[#080f1a] border border-slate-700/60 rounded-lg p-3 overflow-auto max-h-40 text-rose-200">
              {this.state.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 px-4 py-2 rounded-lg bg-teal-300 text-slate-950 font-semibold text-sm hover:bg-teal-200 transition"
            >
              Recharger Luxon Capital
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
