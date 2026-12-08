# Luxon Capital V3.0 — Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Strict Multi-User Isolation:** Every financial document resides under `/users/{userId}/...`, requires `request.auth.uid == userId`, `request.auth.token.email_verified == true`, and enforces `data.uid == request.auth.uid`.
2. **PII Isolation:** Only `/users/{userId}/private/{docId}` stores `email` and `displayName`. No blanket `isSignedIn()` read exists anywhere in the database.
3. **Immutable Ownership & Timestamps:** `uid`, `id`, and `createdAt` cannot be modified after creation; `createdAt == request.time` on create and `updatedAt == request.time` on create/update.
4. **Native Maps & Lists (Zero JSON Strings):** All state metadata, entries, FX maps, and session trade arrays use native Firestore types with explicit `.size()` boundaries.
5. **Immutable Sync Audit Trail:** Entries in `/users/{userId}/syncLogs/{logId}` are append-only (`allow update, delete: if false`).
6. **Strict Schema Enforcement & Query Guarding:** Every write evaluates `isValid[Entity](incoming())` with `keys().hasAll(...)` + `keys().hasOnly(...)` and `affectedKeys().hasOnly(...)`; every `allow list` validates `resource.data.uid == request.auth.uid`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)
1. **Cross-Tenant Profile Read:** User `B` reads `/users/userA/private/profile`.
2. **Cross-Tenant Owner Spoof on Create:** User `B` writes `/users/userB/entities/e1` with `uid: "userA"`.
3. **Unverified Email Bypass:** Authenticated user with `email_verified: false` writes `/users/userA/entities/e1`.
4. **Shadow Ghost Field Injection:** Authenticated owner creates entity with extra key `isAdmin: true` or `role: "superadmin"`.
5. **1.5KB Document ID Poisoning:** Authenticated owner writes `/users/userA/accounts/<2000-char-id>` with invalid characters.
6. **Client Timestamp Forgery:** Authenticated owner creates transaction with `createdAt: "2020-01-01T00:00:00Z"` instead of `serverTimestamp()`.
7. **Immutable Field Mutation:** Authenticated owner updates `uid` or `createdAt` on an existing ledger transaction.
8. **Sync Log Tampering:** Authenticated owner attempts `update` or `delete` on `/users/userA/syncLogs/log1`.
9. **Oversized String Exhaustion (DoW):** Owner submits a `20KB` `description` on `ledgerEntries`.
10. **Unbounded Array Injection:** Owner submits `> 200` trades in a `tradingSessions` document or non-map array element.
11. **Value Type Poisoning on Update:** Owner updates `budgetItems/b1` setting `amount: "100"` (string instead of number) or `type: "hacked"`.
12. **Blanket Collection Scrape:** Authenticated User `B` queries `collection(db, "users/userA/ledgerEntries")` without matching `userId`.
