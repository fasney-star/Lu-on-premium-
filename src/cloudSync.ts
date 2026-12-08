import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';

export interface CloudSyncMeta {
  schemaVersion: number;
  payloadHash: string;
  appVersion: string;
}

export interface CloudSummary {
  hasCloudWorkspace: boolean;
  payloadHash: string | null;
  schemaVersion: number | null;
  updatedAtISO: string | null;
  recentLogs: Array<{
    at: string;
    action: string;
    recordsCount: number;
    payloadHash: string;
    deviceLabel: string;
  }>;
}

export interface PushWorkspaceResult {
  pushedCount: number;
  skippedCount: number;
  deletedCount: number;
}

export interface PullWorkspaceResult {
  found: boolean;
  data: Record<string, unknown> | null;
}

function toValidId(raw: unknown, fallbackPrefix: string, idx: number): string {
  const str = String(raw ?? `${fallbackPrefix}-${idx}`).replace(/[^a-zA-Z0-9_-]/g, '_');
  const trimmed = str.slice(0, 128);
  return trimmed.length > 0 ? trimmed : `${fallbackPrefix}-${idx}`;
}

function clampStr(raw: unknown, maxLen: number, fallback = ''): string {
  const s = typeof raw === 'string' ? raw : raw == null ? fallback : String(raw);
  return s.slice(0, maxLen);
}

function toFiniteNum(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function toBoundedMapList(raw: unknown, maxLen: number): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    .slice(-maxLen);
}

function toCurrency(raw: unknown, fallback = 'USD'): string {
  const s = clampStr(raw, 8, fallback).trim().toUpperCase();
  return s.length >= 3 ? s : fallback;
}

function isoFromTimestamp(val: unknown): string | null {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return null;
}

function stableComparable(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableComparable).join(',') + ']';
  const entries = Object.entries(val as Record<string, unknown>)
    .filter(([k, v]) => k !== 'uid' && k !== 'createdAt' && k !== 'updatedAt' && v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stableComparable(v)).join(',') + '}';
}

function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web';
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS Web';
  if (/Android/i.test(ua)) return 'Android Web';
  if (/Mac/i.test(ua)) return 'macOS Web';
  if (/Win/i.test(ua)) return 'Windows Web';
  return 'Web Browser';
}

export async function ensureUserProfile(user: User, appVersion: string): Promise<void> {
  const profilePath = `users/${user.uid}/private/profile`;
  const profileRef = doc(db, 'users', user.uid, 'private', 'profile');
  const email = clampStr(user.email || 'user@luxon.local', 254);
  const displayName = clampStr(user.displayName || email, 120);
  const safeVersion = clampStr(appVersion || '3.0.0', 24);

  let exists = false;
  try {
    const snap = await getDoc(profileRef);
    exists = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  try {
    if (exists) {
      await updateDoc(profileRef, {
        email,
        displayName,
        appVersion: safeVersion,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(profileRef, {
        uid: user.uid,
        email,
        displayName,
        appVersion: safeVersion,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, profilePath);
  }
}

export async function getCloudSummary(user: User): Promise<CloudSummary> {
  const metaPath = `users/${user.uid}/vaultMeta/primary`;
  const logsPath = `users/${user.uid}/syncLogs`;

  let hasCloudWorkspace = false;
  let payloadHash: string | null = null;
  let schemaVersion: number | null = null;
  let updatedAtISO: string | null = null;

  try {
    const metaSnap = await getDoc(doc(db, 'users', user.uid, 'vaultMeta', 'primary'));
    if (metaSnap.exists()) {
      const m = metaSnap.data();
      hasCloudWorkspace = true;
      payloadHash = typeof m.payloadHash === 'string' ? m.payloadHash : null;
      schemaVersion = typeof m.schemaVersion === 'number' ? m.schemaVersion : null;
      updatedAtISO = isoFromTimestamp(m.updatedAt);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, metaPath);
  }

  const recentLogs: CloudSummary['recentLogs'] = [];
  try {
    const q = query(
      collection(db, 'users', user.uid, 'syncLogs'),
      orderBy('createdAt', 'desc'),
      limit(15)
    );
    const snaps = await getDocs(q);
    snaps.forEach((d) => {
      const x = d.data();
      recentLogs.push({
        at: isoFromTimestamp(x.createdAt) || '',
        action: String(x.action || 'SYNC'),
        recordsCount: Number(x.recordsCount || 0),
        payloadHash: String(x.payloadHash || ''),
        deviceLabel: String(x.deviceLabel || 'Web'),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, logsPath);
  }

  return {
    hasCloudWorkspace,
    payloadHash,
    schemaVersion,
    updatedAtISO,
    recentLogs,
  };
}

async function syncCollectionDocs(
  uid: string,
  collName: string,
  desiredItems: Array<{ id: string; fields: Record<string, unknown> }>,
  immutableOnUpdate = false
): Promise<{ pushed: number; skipped: number; deleted: number }> {
  const collPath = `users/${uid}/${collName}`;
  const collRef = collection(db, 'users', uid, collName);
  const existingMap = new Map<string, Record<string, unknown>>();

  try {
    const snaps = await getDocs(query(collRef, limit(500)));
    snaps.forEach((d) => {
      existingMap.set(d.id, d.data() as Record<string, unknown>);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, collPath);
  }

  let pushed = 0;
  let skipped = 0;
  let deleted = 0;
  const desiredIds = new Set<string>();

  for (const item of desiredItems) {
    desiredIds.add(item.id);
    const existing = existingMap.get(item.id);
    const docRef = doc(db, 'users', uid, collName, item.id);
    const docPath = `${collPath}/${item.id}`;

    if (!existing) {
      try {
        await setDoc(docRef, {
          uid,
          id: item.id,
          ...item.fields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        pushed++;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, docPath);
      }
    } else if (stableComparable({ id: item.id, ...item.fields }) !== stableComparable(existing)) {
      if (immutableOnUpdate) {
        // Ledger transactions only permit status / reversalOf / updatedAt mutations
        const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if ('status' in item.fields) patch.status = item.fields.status;
        if ('reversalOf' in item.fields) patch.reversalOf = item.fields.reversalOf;
        if (
          patch.status === existing.status &&
          patch.reversalOf === existing.reversalOf
        ) {
          skipped++;
          continue;
        }
        try {
          await updateDoc(docRef, patch);
          pushed++;
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, docPath);
        }
      } else {
        try {
          await updateDoc(docRef, {
            ...item.fields,
            updatedAt: serverTimestamp(),
          });
          pushed++;
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, docPath);
        }
      }
    } else {
      skipped++;
    }
  }

  for (const existingId of existingMap.keys()) {
    if (!desiredIds.has(existingId)) {
      const docPath = `${collPath}/${existingId}`;
      try {
        await deleteDoc(doc(db, 'users', uid, collName, existingId));
        deleted++;
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, docPath);
      }
    }
  }

  return { pushed, skipped, deleted };
}

export async function pushWorkspaceToCloud(
  user: User,
  workspaceData: Record<string, unknown>,
  meta: CloudSyncMeta
): Promise<PushWorkspaceResult> {
  const uid = user.uid;
  const core = (workspaceData.core as Record<string, unknown>) || {};
  const risk = (workspaceData.risk as Record<string, unknown>) || {};
  const pocketOption = (workspaceData.pocketOption as Record<string, unknown>) || {};
  const networth = (workspaceData.networth as Record<string, unknown>) || {};
  const mobileMoney = (workspaceData.mobileMoney as Record<string, unknown>) || {};

  const baseCurrency = toCurrency(core.baseCurrency, 'USD');

  // 1. Entities
  const rawEntities = Array.isArray(core.entities) ? (core.entities as Record<string, unknown>[]) : [];
  const entityItems = rawEntities.map((e, i) => ({
    id: toValidId(e.id, 'entity', i),
    fields: {
      name: clampStr(e.name, 160, 'Entity'),
      type: e.type === 'business' ? 'business' : 'personal',
      currency: toCurrency(e.currency, baseCurrency),
    },
  }));

  // 2. Accounts
  const rawAccounts = Array.isArray(core.accounts) ? (core.accounts as Record<string, unknown>[]) : [];
  const accountExtras: Record<string, unknown> = {};
  const accountItems = rawAccounts.map((a, i) => {
    const id = toValidId(a.id, 'acc', i);
    if (typeof a.system === 'string' || a.kind || a.counterpartyId) {
      accountExtras[id] = {
        systemLabel: typeof a.system === 'string' ? a.system : undefined,
        kind: a.kind,
        counterpartyId: a.counterpartyId,
      };
    }
    const fields: Record<string, unknown> = {
      entityId: clampStr(a.entityId || 'entity-personal', 128),
      name: clampStr(a.name, 160, 'Account'),
      type: ['asset', 'liability', 'equity', 'income', 'expense'].includes(String(a.type))
        ? String(a.type)
        : 'asset',
      currency: toCurrency(a.currency, baseCurrency),
      openingBalance: toFiniteNum(a.openingBalance, 0),
    };
    if (typeof a.minorUnits === 'number' && Number.isInteger(a.minorUnits) && a.minorUnits >= 0 && a.minorUnits <= 4) {
      fields.minorUnits = a.minorUnits;
    }
    if (typeof a.channel === 'string' && a.channel) {
      fields.channel = clampStr(a.channel, 40);
    }
    if (typeof a.system === 'boolean') {
      fields.system = a.system;
    } else if (typeof a.system === 'string' && a.system.length > 0) {
      fields.system = true;
    }
    return { id, fields };
  });

  // 3. Ledger Transactions
  const rawTxs = Array.isArray(core.transactions) ? (core.transactions as Record<string, unknown>[]) : [];
  const txItems = rawTxs.map((tx, i) => {
    const fields: Record<string, unknown> = {
      date: clampStr(tx.date || new Date().toISOString().slice(0, 10), 32),
      description: clampStr(tx.description || '', 320),
      type: clampStr(tx.type || 'journal', 40),
      amount: toFiniteNum(tx.amount, 0),
      currency: toCurrency(tx.currency, baseCurrency),
      entries: toBoundedMapList(tx.entries, 20),
    };
    if (typeof tx.fxMode === 'string') fields.fxMode = clampStr(tx.fxMode, 40);
    if (tx.fxUnitsPerUSD === null || typeof tx.fxUnitsPerUSD === 'number') fields.fxUnitsPerUSD = tx.fxUnitsPerUSD;
    if (tx.fxToUSD === null || typeof tx.fxToUSD === 'number') fields.fxToUSD = tx.fxToUSD;
    if (tx.baseAmountUSD === null || typeof tx.baseAmountUSD === 'number') fields.baseAmountUSD = tx.baseAmountUSD;
    if (typeof tx.status === 'string') fields.status = clampStr(tx.status, 32);
    if (tx.reversalOf === null || typeof tx.reversalOf === 'string') {
      fields.reversalOf = tx.reversalOf === null ? null : clampStr(tx.reversalOf, 128);
    }
    return { id: toValidId(tx.id, 'tx', i), fields };
  });

  // 4. Trading Sessions (closed sessions + optional active session)
  const rawSessions = Array.isArray(workspaceData.sessions) ? (workspaceData.sessions as Record<string, unknown>[]) : [];
  const sessionItems = rawSessions.map((s, i) => {
    const fields: Record<string, unknown> = {
      date: clampStr(s.date || '', 32),
      capitalStart: toFiniteNum(s.capitalStart, 0),
      payout: Math.min(200, Math.max(1, toFiniteNum(s.payout, 92))),
      trades: toBoundedMapList(s.trades, 200),
      isActive: false,
    };
    if (typeof s.capitalCurrent === 'number') fields.capitalCurrent = s.capitalCurrent;
    if (typeof s.capitalEnd === 'number') fields.capitalEnd = s.capitalEnd;
    if (typeof s.count === 'number' && Number.isInteger(s.count)) fields.count = s.count;
    if (typeof s.stake === 'number') fields.stake = s.stake;
    if (typeof s.risk === 'number') fields.risk = s.risk;
    if (typeof s.target === 'number') fields.target = s.target;
    return { id: toValidId(s.id, 'session', i), fields };
  });

  // 5. MT5 Trades
  const rawTrades = Array.isArray(risk.trades) ? (risk.trades as Record<string, unknown>[]) : [];
  const tradeExtras: Record<string, unknown> = {};
  const mt5Items = rawTrades.map((t, i) => {
    const id = toValidId(t.id, 'mt5', i);
    tradeExtras[id] = {
      strategy: t.strategy,
      note: t.note,
      rMultiple: t.rMultiple,
      ledgerTransactionId: t.ledgerTransactionId,
      ledgerStatus: t.ledgerStatus,
    };
    const fields: Record<string, unknown> = {
      profileId: clampStr(t.profileId || 'default', 128),
      date: clampStr(t.date || '', 32),
      netPnl: toFiniteNum(t.netPnl, 0),
      currency: toCurrency(t.currency, baseCurrency),
    };
    if (typeof t.symbol === 'string') fields.symbol = clampStr(t.symbol, 32);
    if (typeof t.direction === 'string') fields.direction = clampStr(t.direction, 16);
    if (typeof t.marketSession === 'string') fields.marketSession = clampStr(t.marketSession, 64);
    if (typeof t.plannedRisk === 'number' && Number.isFinite(t.plannedRisk)) fields.plannedRisk = t.plannedRisk;
    if (typeof t.status === 'string') fields.status = clampStr(t.status, 32);
    return { id, fields };
  });

  // 6. Risk Profiles
  const rawProfiles = Array.isArray(risk.profiles) ? (risk.profiles as Record<string, unknown>[]) : [];
  const profileItems = rawProfiles.map((p, i) => {
    const fields: Record<string, unknown> = {
      name: clampStr(p.name, 120, 'Profile'),
      initialEquity: toFiniteNum(p.initialEquity, 0),
      currency: toCurrency(p.currency, baseCurrency),
    };
    if (typeof p.accountId === 'string') fields.accountId = clampStr(p.accountId, 128);
    if (typeof p.maxRiskPct === 'number' && Number.isFinite(p.maxRiskPct)) fields.maxRiskPct = p.maxRiskPct;
    return { id: toValidId(p.id, 'rp', i), fields };
  });

  // 7. Budget Items (income/expense in budgetItems; withdrawal/deposit preserved in netWorthSettings)
  const rawBudget = Array.isArray(workspaceData.budget) ? (workspaceData.budget as Record<string, unknown>[]) : [];
  const extraBudgetItems: Record<string, unknown>[] = [];
  const budgetItems: Array<{ id: string; fields: Record<string, unknown> }> = [];
  rawBudget.forEach((b, i) => {
    if (b.type === 'income' || b.type === 'expense') {
      const fields: Record<string, unknown> = {
        date: clampStr(b.date || '', 32),
        type: b.type,
        desc: clampStr(b.desc || '', 240),
        amount: toFiniteNum(b.amount, 0),
      };
      if (typeof b.category === 'string') fields.category = clampStr(b.category, 80);
      budgetItems.push({ id: toValidId(b.id, 'budget', i), fields });
    } else {
      extraBudgetItems.push(b);
    }
  });

  // 8. Goals (contributions preserved in netWorthSettings)
  const rawGoals = Array.isArray(workspaceData.goals) ? (workspaceData.goals as Record<string, unknown>[]) : [];
  const goalContributions: Record<string, unknown> = {};
  const goalItems = rawGoals.map((g, i) => {
    const id = toValidId(g.id, 'goal', i);
    if (Array.isArray(g.contributions)) goalContributions[id] = g.contributions;
    return {
      id,
      fields: {
        name: clampStr(g.name, 160, 'Goal'),
        price: toFiniteNum(g.price, 0),
        saved: toFiniteNum(g.saved, 0),
        done: Boolean(g.done),
      },
    };
  });

  // 9. Mobile Money Ops
  const rawMmOps = Array.isArray(mobileMoney.operations) ? (mobileMoney.operations as Record<string, unknown>[]) : [];
  const mmItems = rawMmOps.map((op, i) => {
    const channel = op.provider === 'natcash' || op.channel === 'natcash' ? 'natcash' : 'moncash';
    const fields: Record<string, unknown> = {
      channel,
      opType: clampStr(op.type || op.opType || 'cash_in', 40),
      date: clampStr(op.date || '', 32),
      amount: toFiniteNum(op.amount, 0),
      currency: toCurrency(op.currency, 'HTG'),
    };
    if (typeof op.commission === 'number' && Number.isFinite(op.commission)) fields.commission = op.commission;
    if (typeof op.fee === 'number' && Number.isFinite(op.fee)) fields.fee = op.fee;
    const note = op.note ?? op.description;
    if (typeof note === 'string') fields.note = clampStr(note, 240);
    return { id: toValidId(op.id, 'mm', i), fields };
  });

  const results = await Promise.all([
    syncCollectionDocs(uid, 'entities', entityItems),
    syncCollectionDocs(uid, 'accounts', accountItems),
    syncCollectionDocs(uid, 'ledgerEntries', txItems, true),
    syncCollectionDocs(uid, 'tradingSessions', sessionItems),
    syncCollectionDocs(uid, 'mt5Trades', mt5Items),
    syncCollectionDocs(uid, 'riskProfiles', profileItems),
    syncCollectionDocs(uid, 'budgetItems', budgetItems),
    syncCollectionDocs(uid, 'goals', goalItems),
    syncCollectionDocs(uid, 'mobileMoneyOps', mmItems),
  ]);

  let pushedCount = results.reduce((s, r) => s + r.pushed, 0);
  const skippedCount = results.reduce((s, r) => s + r.skipped, 0);
  const deletedCount = results.reduce((s, r) => s + r.deleted, 0);

  // Sync VaultMeta primary document
  const metaPath = `users/${uid}/vaultMeta/primary`;
  const metaRef = doc(db, 'users', uid, 'vaultMeta', 'primary');
  let existingMetaVersion = 0;
  let metaExists = false;
  try {
    const snap = await getDoc(metaRef);
    if (snap.exists()) {
      metaExists = true;
      existingMetaVersion = Number(snap.data().version || 1);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, metaPath);
  }

  const schemaVer = Math.min(999, Math.max(260, Math.trunc(toFiniteNum(meta.schemaVersion, 300))));
  const metaPayload = {
    schemaVersion: schemaVer,
    payloadHash: clampStr(meta.payloadHash, 128),
    version: existingMetaVersion + 1,
    capital: typeof workspaceData.capital === 'number' && Number.isFinite(workspaceData.capital) ? workspaceData.capital : 0,
    fxRates: (core.fxRates as Record<string, unknown>) || {},
    fxRateHistory: toBoundedMapList(core.fxRateHistory, 250),
    netWorthHistory: toBoundedMapList(core.netWorthHistory, 365),
    businessModels: (workspaceData.businessModels as Record<string, unknown>) || {},
    budgetPlans: (workspaceData.budgetPlans as Record<string, unknown>) || {},
    pocketOptionSettings: (pocketOption.settings as Record<string, unknown>) || {},
    netWorthSettings: {
      assets: Array.isArray(networth.assets) ? networth.assets : [],
      liabilities: Array.isArray(networth.liabilities) ? networth.liabilities : [],
      includeTrading: networth.includeTrading !== false,
      includeLegacyInConsolidated: Boolean(networth.includeLegacyInConsolidated),
      baseCurrency,
      currencies: Array.isArray(core.currencies) ? core.currencies : ['USD', 'HTG', 'EUR'],
      allocationRules: Array.isArray(core.allocationRules) ? core.allocationRules : [],
      migrations: (core.migrations as Record<string, unknown>) || {},
      capitalIsNull: workspaceData.capital == null,
      activeSession: workspaceData.session ?? null,
      riskLimits: risk.limits ?? null,
      goalContributions,
      extraBudgetItems,
      accountExtras,
      tradeExtras,
    },
    mobileMoneyConfig: {
      activeProvider: mobileMoney.activeProvider || 'moncash',
      providers: mobileMoney.providers || {},
      reconciliations: Array.isArray(mobileMoney.reconciliations) ? mobileMoney.reconciliations : [],
    },
    audit: toBoundedMapList(core.auditLog, 250),
  };

  try {
    if (metaExists) {
      await updateDoc(metaRef, {
        ...metaPayload,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(metaRef, {
        uid,
        metaId: 'primary',
        ...metaPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    pushedCount++;
  } catch (error) {
    handleFirestoreError(error, metaExists ? OperationType.UPDATE : OperationType.CREATE, metaPath);
  }

  // Append immutable sync audit log
  const totalRecords =
    entityItems.length +
    accountItems.length +
    txItems.length +
    sessionItems.length +
    mt5Items.length +
    profileItems.length +
    budgetItems.length +
    goalItems.length +
    mmItems.length;

  const logId = `sync_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const logPath = `users/${uid}/syncLogs/${logId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'syncLogs', logId), {
      uid,
      id: logId,
      action: 'PUSH_WORKSPACE',
      payloadHash: clampStr(meta.payloadHash, 128),
      recordsCount: totalRecords,
      deviceLabel: clampStr(getDeviceLabel(), 80),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, logPath);
  }

  return { pushedCount, skippedCount, deletedCount };
}

async function readUserCollection(uid: string, collName: string): Promise<Record<string, unknown>[]> {
  const collPath = `users/${uid}/${collName}`;
  try {
    const snaps = await getDocs(query(collection(db, 'users', uid, collName), limit(500)));
    const items: Record<string, unknown>[] = [];
    snaps.forEach((d) => items.push(d.data() as Record<string, unknown>));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, collPath);
  }
}

export async function pullWorkspaceFromCloud(user: User): Promise<PullWorkspaceResult> {
  const uid = user.uid;
  const metaPath = `users/${uid}/vaultMeta/primary`;
  let metaData: Record<string, unknown> | null = null;

  try {
    const snap = await getDoc(doc(db, 'users', uid, 'vaultMeta', 'primary'));
    if (!snap.exists()) {
      return { found: false, data: null };
    }
    metaData = snap.data() as Record<string, unknown>;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, metaPath);
  }

  const [
    entities,
    accounts,
    ledgerEntries,
    tradingSessions,
    mt5Trades,
    riskProfiles,
    budgetItems,
    goals,
    mobileMoneyOps,
  ] = await Promise.all([
    readUserCollection(uid, 'entities'),
    readUserCollection(uid, 'accounts'),
    readUserCollection(uid, 'ledgerEntries'),
    readUserCollection(uid, 'tradingSessions'),
    readUserCollection(uid, 'mt5Trades'),
    readUserCollection(uid, 'riskProfiles'),
    readUserCollection(uid, 'budgetItems'),
    readUserCollection(uid, 'goals'),
    readUserCollection(uid, 'mobileMoneyOps'),
  ]);

  const nwSettings = (metaData?.netWorthSettings as Record<string, unknown>) || {};
  const mmConfig = (metaData?.mobileMoneyConfig as Record<string, unknown>) || {};
  const goalContributions = (nwSettings.goalContributions as Record<string, unknown>) || {};
  const accountExtras = (nwSettings.accountExtras as Record<string, Record<string, unknown>>) || {};
  const tradeExtras = (nwSettings.tradeExtras as Record<string, Record<string, unknown>>) || {};
  const extraBudgetItems = Array.isArray(nwSettings.extraBudgetItems)
    ? (nwSettings.extraBudgetItems as Record<string, unknown>[])
    : [];

  const restoredAccounts = accounts.map((a) => {
    const ex = accountExtras[String(a.id)] || {};
    return {
      ...a,
      ...(ex.systemLabel ? { system: ex.systemLabel } : {}),
      ...(ex.kind ? { kind: ex.kind } : {}),
      ...(ex.counterpartyId ? { counterpartyId: ex.counterpartyId } : {}),
    };
  });

  const restoredTrades = mt5Trades.map((t) => {
    const ex = tradeExtras[String(t.id)] || {};
    return { ...t, ...ex };
  });

  const restoredGoals = goals.map((g) => ({
    ...g,
    contributions: Array.isArray(goalContributions[String(g.id)]) ? goalContributions[String(g.id)] : [],
  }));

  const restoredMmOps = mobileMoneyOps.map((op) => ({
    id: op.id,
    provider: op.channel,
    type: op.opType,
    date: op.date,
    amount: op.amount,
    currency: op.currency,
    commission: op.commission ?? 0,
    fee: op.fee ?? 0,
    description: op.note ?? '',
  }));

  const restoredData: Record<string, unknown> = {
    capital: nwSettings.capitalIsNull ? null : metaData?.capital ?? null,
    session: nwSettings.activeSession ?? null,
    sessions: tradingSessions,
    budget: [...budgetItems, ...extraBudgetItems],
    goals: restoredGoals,
    networth: {
      assets: Array.isArray(nwSettings.assets) ? nwSettings.assets : [],
      liabilities: Array.isArray(nwSettings.liabilities) ? nwSettings.liabilities : [],
      includeTrading: nwSettings.includeTrading !== false,
      includeLegacyInConsolidated: Boolean(nwSettings.includeLegacyInConsolidated),
    },
    core: {
      version: 227,
      baseCurrency: nwSettings.baseCurrency || 'USD',
      currencies: Array.isArray(nwSettings.currencies) ? nwSettings.currencies : ['USD', 'HTG', 'EUR'],
      entities,
      accounts: restoredAccounts,
      transactions: ledgerEntries,
      fxRates: metaData?.fxRates || {},
      fxRateHistory: Array.isArray(metaData?.fxRateHistory) ? metaData.fxRateHistory : [],
      netWorthHistory: Array.isArray(metaData?.netWorthHistory) ? metaData.netWorthHistory : [],
      allocationRules: Array.isArray(nwSettings.allocationRules) ? nwSettings.allocationRules : [],
      migrations: (nwSettings.migrations as Record<string, unknown>) || {},
      auditLog: Array.isArray(metaData?.audit) ? metaData.audit : [],
    },
    risk: {
      version: 230,
      limits: nwSettings.riskLimits || {
        maxTradePct: 1,
        maxDailyPct: 2,
        maxWeeklyPct: 5,
        maxTradesDay: 5,
        maxConsecutive: 2,
      },
      profiles: riskProfiles,
      trades: restoredTrades,
    },
    pocketOption: {
      settings: metaData?.pocketOptionSettings || {
        riskProfiles: { low: 1.24, medium: 1.5, high: 2.0 },
        defaultPayout: 92,
        minStake: 1,
        maxMartingaleSteps: 10,
      },
    },
    businessModels: metaData?.businessModels || {},
    budgetPlans: metaData?.budgetPlans || { monthlyBudgets: [], forecasts: [] },
    mobileMoney: {
      version: 264,
      activeProvider: mmConfig.activeProvider || 'moncash',
      providers: mmConfig.providers || {},
      operations: restoredMmOps,
      reconciliations: Array.isArray(mmConfig.reconciliations) ? mmConfig.reconciliations : [],
    },
  };

  return { found: true, data: restoredData };
}
