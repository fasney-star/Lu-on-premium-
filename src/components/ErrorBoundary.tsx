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
        <div className="min-h-screen bg-[#10151D] text-[#F2F5F8] flex items-center justify-center p-6 font-sans">
          <div className="max-w-lg w-full rounded-2xl border border-[#E06C75]/35 bg-[#151D27] p-6 shadow-xl">
            <div className="text-xs uppercase tracking-widest text-[#E06C75] font-semibold">
              Luxon Capital · Protection Système
            </div>
            <h1 className="text-xl font-bold mt-2">Une erreur est survenue</h1>
            <p className="text-sm text-[#A7B1BF] mt-2">
              Tes données locales restent protégées. Recharge l’application ou vérifie la connexion cloud.
            </p>
            <pre className="mt-4 text-xs bg-[#10151D] border border-white/10 rounded-lg p-3 overflow-auto max-h-40 text-[#F5C2C7]">
              {this.state.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 px-4 py-2 rounded-lg bg-gradient-to-r from-[#16A078] to-[#08785E] text-[#F2F5F8] font-semibold text-sm hover:opacity-95 transition"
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
