import React, { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../pwa/usePWAInstall';

export const PWAInstallButton: React.FC<{
  hookState?: ReturnType<typeof usePWAInstall>;
}> = ({ hookState }) => {
  const internalState = usePWAInstall();
  const { isInstallable, isInstalled, isIOS, install } = hookState || internalState;
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Installer l’application Luxon Capital"
        className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-xl border border-teal-300/40 bg-[#0e1828]/95 px-4 py-2 text-xs font-bold text-teal-300 shadow-lg backdrop-blur hover:bg-[#142236] transition"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
          />
        </svg>
        Installer l’app PWA
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-xl border border-amber-300/35 bg-[#0e1828]/95 px-3.5 py-2 text-xs font-semibold text-amber-200 shadow-lg backdrop-blur hover:bg-[#142236] transition"
        >
          Installer sur iOS
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <div className="w-full max-w-sm rounded-2xl border border-teal-300/25 bg-[#0e1828] p-6 text-[#edf3fc] shadow-2xl">
              <h3 className="text-base font-bold text-teal-300">Installer Luxon Capital sur iPhone / iPad</h3>
              <p className="mt-3 text-sm text-slate-300 leading-relaxed">
                1. Touche le bouton <strong>Partager</strong> dans la barre Safari.<br />
                2. Fais défiler puis sélectionne <strong>Sur l’écran d’accueil</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-xl bg-teal-300 py-2 text-xs font-bold text-slate-950 hover:bg-teal-200 transition"
              >
                Fermer
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/95 px-3.5 py-2 text-xs font-bold text-slate-950 shadow-lg"
    >
      <span className="h-2 w-2 rounded-full bg-slate-950 animate-pulse" />
      Mode Hors-ligne — Données locales en cache actives
    </div>
  );
};
