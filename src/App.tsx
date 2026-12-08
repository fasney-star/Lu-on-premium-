/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { registerSW } from 'virtual:pwa-register';
import { OfflineIndicator, PWAInstallButton } from './components/PWAControls';
import {
  ensureUserProfile,
  getCloudSummary,
  pullWorkspaceFromCloud,
  pushWorkspaceToCloud,
} from './cloudSync';
import { auth, signInWithGoogle, signOutUser, testConnection } from './firebase';
import { useOnlineStatus, usePWAInstall } from './pwa/usePWAInstall';

export interface LuxonBridgeUser {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
}

export interface LuxonV3Bridge {
  getState: () => {
    authReady: boolean;
    user: LuxonBridgeUser | null;
    isOnline: boolean;
    isInstallable: boolean;
    isInstalled: boolean;
    isIOS: boolean;
  };
  signInGoogle: () => Promise<LuxonBridgeUser>;
  signOut: () => Promise<void>;
  pushWorkspace: (
    workspaceData: Record<string, unknown>,
    meta: { schemaVersion: number; payloadHash: string; appVersion: string }
  ) => Promise<unknown>;
  pullWorkspace: () => Promise<unknown>;
  getCloudSummary: () => Promise<unknown>;
  triggerInstall: () => Promise<boolean>;
}

declare global {
  interface Window {
    __LUXON_V3_BRIDGE__?: LuxonV3Bridge;
  }
}

export default function App() {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const pwaState = usePWAInstall();
  const isOnline = useOnlineStatus();

  useEffect(() => {
    registerSW({ immediate: true });
    void testConnection();

    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void ensureUserProfile(nextUser, '3.0.0').catch((err) =>
          console.warn('Profile bootstrap deferred:', err)
        );
      }
    });
    return () => unsub();
  }, []);

  const toBridgeUser = (u: User | null): LuxonBridgeUser | null =>
    u
      ? {
          uid: u.uid,
          email: u.email || '',
          displayName: u.displayName || u.email || 'Utilisateur',
          emailVerified: Boolean(u.emailVerified),
        }
      : null;

  useEffect(() => {
    const stateSnapshot = {
      authReady,
      user: toBridgeUser(user),
      isOnline,
      isInstallable: pwaState.isInstallable,
      isInstalled: pwaState.isInstalled,
      isIOS: pwaState.isIOS,
    };

    window.__LUXON_V3_BRIDGE__ = {
      getState: () => stateSnapshot,
      signInGoogle: async () => {
        const loggedUser = await signInWithGoogle();
        await ensureUserProfile(loggedUser, '3.0.0');
        return toBridgeUser(loggedUser)!;
      },
      signOut: async () => {
        await signOutUser();
      },
      pushWorkspace: async (workspaceData, meta) => {
        const current = auth.currentUser;
        if (!current) throw new Error('Authentification Google requise avant synchronisation cloud.');
        return pushWorkspaceToCloud(current, workspaceData, meta);
      },
      pullWorkspace: async () => {
        const current = auth.currentUser;
        if (!current) throw new Error('Authentification Google requise avant récupération cloud.');
        return pullWorkspaceFromCloud(current);
      },
      getCloudSummary: async () => {
        const current = auth.currentUser;
        if (!current) return { hasCloudWorkspace: false, payloadHash: null, schemaVersion: null, updatedAtISO: null, recentLogs: [] };
        return getCloudSummary(current);
      },
      triggerInstall: async () => pwaState.install(),
    };

    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'LUXON_V3_BRIDGE_STATE', payload: stateSnapshot },
        window.location.origin
      );
    } catch {
      // Ignore postMessage before iframe mount
    }
  }, [authReady, user, isOnline, pwaState.isInstallable, pwaState.isInstalled, pwaState.isIOS]);

  return (
    <div className="relative w-screen h-screen bg-[#10151D] overflow-hidden">
      <iframe
        ref={iframeRef}
        src="/luxon_capital_v3_0_pwa_cloud_foundation.html"
        title="Luxon Capital"
        className="w-screen h-screen border-0 block"
      />
      <OfflineIndicator />
      <PWAInstallButton hookState={pwaState} />
    </div>
  );
}
