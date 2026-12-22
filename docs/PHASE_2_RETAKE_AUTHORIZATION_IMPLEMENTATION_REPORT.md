# Phase 2 — Termination Enforcement & Staff-Controlled Retake Authorization Implementation Report

**Project:** ExitExam Prep (`/home/srsadmin/exam-prep-deploy`)  
**Host:** `srsadmin1`  
**Branch:** `deployment/next15-security-upgrade`  
**Starting Commit:** `79fe9f51ddaa2a9fe1b7f9d4dc71010e8ce608b7`  
**Date:** 2026-12-21  
**Status:** Implemented and verified against isolated test DB `exitexam_migration_test` (awaiting Phase 2 final review; **not** committed, pushed, or deployed).

---

## 1. Executive Summary

Phase 2 closes Finding **F-01** from `docs/PHASE_1_SECURITY_AUDIT_REPORT.md` — the termination bypass and retake-authorization deadlock on unlimited-attempt examinations.

**Mandatory business rule now enforced uniformly across backend and UI:**

> **Termination always overrides `allow_unlimited_attempts`.** A student whose latest attempt for an examination is `terminated` cannot start a new attempt on either unlimited- or limited-attempt examinations unless an authorized Admin or Instructor (within assigned department scope) explicitly issues an active, unconsumed retake grant linked to that terminated attempt.

Unlimited sequential attempts continue to work unchanged for non-terminated students. Zero database schema changes or migrations were required. All original termination records, violation events, warning counts, previous attempts, results, and activity audit logs remain permanently preserved.

All **186/186** automated checks passed across Phase 2 (`28/28`) and the 6 regression suites (`verify-phase17-ui`, `verify-phase18-direct-registration`, `verify-phase13-profiles`, `verify-phase4-better-auth`, `verify-phase11-policy-and-auth`, `verify-phase12-complete`), alongside clean `eslint`, `tsc --noEmit`, `next build`, and `git diff --check`.

---

## 2. Root Cause

The Phase 1 audit identified two coupled defects:

1. **Staff authorization deadlock:**
   - `ExamIntegrityReviewPanel.tsx` disabled the **Authorize Retake** button whenever `att.studentStats.allowUnlimitedAttempts` was `true`.
   - `IntegrityCenterClient.tsx` had the same unconditional disable condition.
   - `src/actions/integrity.ts` (`authorizeAdditionalExamAttempt`) rejected any retake grant request whenever `examRow.allowUnlimitedAttempts` was `true`.
2. **Server-side termination bypass:**
   - `src/actions/attempts.ts` (`startExamAttempt`) skipped attempt-limit enforcement whenever `allowUnlimitedAttempts` was `true` without checking whether the student's latest attempt was `terminated`.
   - `src/lib/db/student-exams.ts` (`fetchAvailableExamsForStudent`) computed `can_start: !activeAttempt && (isUnlimited || attemptsUsed < effectiveMaxAttempts)` without checking termination holds.
   - `ExamInstructionsClient.tsx` used the same unlimited-attempt check and displayed **Retake Examination** even after a 3-strike termination.

Because both published production exams are configured with `allow_unlimited_attempts = 1` and `max_attempts = 1`, terminated students were able to start subsequent attempts without staff approval, while staff were simultaneously blocked from issuing explicit authorization grants.

---

## 3. Files Changed

### Modified Tracked Files (12)

| File | Purpose |
|---|---|
| `src/lib/exam-integrity.ts` | Added `RetakeAttemptSnapshot`, `RetakeGrantSnapshot`, `RetakeAuthorizationEvaluation`, and pure shared helper `evaluateRetakeAuthorizationState(...)` enforcing the single authoritative rule across server actions, DB loaders, and UI. |
| `src/types/database.types.ts` | Extended `StudentAvailableExam.availability_status` with `'awaiting_retake_authorization'` and added optional `termination_hold_active` / `termination_retake_authorized` booleans. |
| `src/actions/integrity.ts` | Removed the unconditional unlimited-attempt block in `authorizeAdditionalExamAttempt`; evaluates `evaluateRetakeAuthorizationState` inside the `FOR UPDATE` student-row-locked transaction; enforces latest terminated `sourceAttemptId` whenever a termination hold is active (on both limited and unlimited exams); clamps unlimited-exam termination grants strictly to `+1` explicit slot; records `wasTerminationHold` in `admin_activity_logs`; updated `revokeRetakeAuthorization` to block revoking already-consumed `sourceAttemptId`-linked grants (including on unlimited exams). |
| `src/actions/attempts.ts` | Replaced the old `if (!isUnlimited && existingAttempts.length >= effectiveMaxAttempts)` check in `startExamAttempt`'s `FOR UPDATE` transaction with `evaluateRetakeAuthorizationState(...)`. Confirmed this file contains the sole `insert(examAttempts)` call in the repository. |
| `src/lib/db/student-exams.ts` | Updated `fetchAvailableExamsForStudent` to load full grant metadata (`id`, `sourceAttemptId`, `additionalAttempts`, `revokedAt`, `createdAt`), evaluate `evaluateRetakeAuthorizationState(...)`, and populate `availability_status` (`'awaiting_retake_authorization'` when held), `can_start`, `termination_hold_active`, and `termination_retake_authorized`. |
| `src/lib/db/exam-integrity-review.ts` | Updated `hydrateIntegrityDataset` to evaluate `evaluateRetakeAuthorizationState(...)` per `(studentId, examId)`. Exposed `terminationHoldActive`, `terminationRetakeAuthorized`, `isLatestAttempt`, `canAuthorizeRetake`, and `authorizeBlockedReason` on `IntegrityReviewStudentStats`, and `isConsumed` + consumption-aware `canRevoke` on `IntegrityRetakeAuthorizationItem`. |
| `src/components/exams/ExamIntegrityReviewPanel.tsx` | Bound **Authorize Retake** `disabled` strictly to `!att.studentStats.canAuthorizeRetake` with `authorizeBlockedReason` tooltip; added `Awaiting Retake Authorization` / `Retake Authorized` badges on the latest attempt row; added `Revoked` / `Consumed` / `Active Grant` status badges in grant history; displayed unlimited-exam single-slot authorization notice inside the modal while keeping original `terminated` status and violation history intact. |
| `src/components/exams/IntegrityCenterClient.tsx` | Same authorization-button, badge, consumption status, and single-slot modal updates as `ExamIntegrityReviewPanel.tsx`, preserving Admin-only revocation of unused grants. |
| `src/app/(dashboard)/student/exams/[id]/page.tsx` | Queries full retake grant rows and evaluates `evaluateRetakeAuthorizationState(...)` on the server; passes `terminationHoldActive`, `terminationRetakeAuthorized`, `authorizedExtraAttempts`, and `startBlockReason` to `ExamInstructionsClient`. |
| `src/app/(dashboard)/student/exams/[id]/ExamInstructionsClient.tsx` | Displays `Retake Authorization Required` error banner when held (hiding/blocking Start/Retake), displays `Retake Authorized by Staff` notice when explicitly granted, and preserves previous attempt links and theme support. |
| `src/app/(dashboard)/student/exams/StudentExamsClient.tsx` | Renders `Retake Authorization Required` danger badge when `availability_status === 'awaiting_retake_authorization'`, `Retake Authorized` info badge when staff granted a post-termination retake, and updated attempt-box status caption. |
| `scripts/verify-phase11-policy-and-auth.mjs` | Updated legacy lines 809–839 (which previously expected a terminated student to immediately start Attempt #2 without staff approval) to verify denied-before-grant → Admin authorization → allowed Attempt #2 → denied-before-grant after Attempt #2 termination. Added `src/actions/integrity.ts` to its temporary TypeScript compilation config. |

### New Untracked File (Phase 2)

| File | Purpose |
|---|---|
| `scripts/verify-phase2-retake-authorization.mjs` | Isolated end-to-end verification suite locked to `exitexam_migration_test` (28 checks covering all 20 required scenarios plus SSR page verification, concurrency serialization, cleanup, and read-only `exitexam_prep` snapshot check). |

*(All 7 pre-existing untracked files and `docs/PHASE_1_SECURITY_AUDIT_REPORT.md` were preserved untouched.)*

---

## 4. Authorization Behavior

### Evaluation Rules (`evaluateRetakeAuthorizationState`)

- **`terminationHoldActive`:** `true` when the student's latest attempt (`MAX(attempt_number)`) has `status === 'terminated'` AND remaining unconsumed active grants covering that termination (`sourceAttemptId === latestTerminated.id`, or legacy grant with `sourceAttemptId === null` and `createdAt >= submittedAt`) equal `0`.
- **`terminationRetakeAuthorized`:** `true` when the latest attempt is `terminated` AND `terminationGrantsRemaining > 0`.
- **`canStartNewAttempt`:** `false` if there is an `in_progress` attempt, if `terminationHoldActive` is `true` (on both limited and unlimited exams), or if `!allowUnlimitedAttempts && attempts.length >= effectiveMaxAttempts`.
- **`canAuthorizeRetake`:** `false` if there is an `in_progress` attempt, if the student has zero attempts, if `latestIsTerminated && terminationGrantsRemaining > 0` (prevents duplicate active grants for the same termination), or if `allowUnlimitedAttempts && !latestIsTerminated`.
- **UI row scoping:** In `ExamIntegrityReviewPanel` and `IntegrityCenterClient`, `canAuthorizeRetake` is additionally gated by `isLatestAttempt` so staff always authorize against the student's latest attempt record.

### Role Workflows

- **Admin:** Can view all terminated/flagged attempts across all departments, authorize retakes for terminated students on both unlimited- and limited-attempt exams, review grant history, and revoke **unused** grants (`!isConsumed && !hasActiveAttempt`). Cannot revoke consumed grants or duplicate active grants.
- **Instructor:** Same review and authorization workflow, strictly scoped to assigned departments via `verifyDepartmentAuthorization`. Cross-department requests are rejected server-side (`Unauthorized`). Revocation remains Admin-only (`requireAdmin`).
- **Student:** Cannot authorize or revoke retakes (`requireInstructor` / `requireAdmin`). Sees **Retake Authorization Required** on `/student/exams` and `/student/exams/[id]` when held; sees **Retake Authorized by Staff** once approved. On unlimited-attempt exams, a single termination hold grants strictly `+1` post-termination attempt slot.

---

## 5. Security Enforcement

All server-side entry points that create, resume, or report start eligibility share `evaluateRetakeAuthorizationState`:

| Server-Side Path | Enforcement |
|---|---|
| `src/actions/attempts.ts` — `startExamAttempt` (sole `insert(examAttempts)` in repo) | Authenticates student, syncs expired attempts, checks department/exam eligibility, locks `profiles` row `FOR UPDATE`, evaluates `evaluateRetakeAuthorizationState`, rejects any terminated hold without an active unconsumed grant, and inserts a new attempt with `nextAttemptNumber`. |
| `src/actions/attempts.ts` — `getActiveAttemptSession` | Continues rejecting `terminated` attempts from resuming. |
| `src/lib/db/student-exams.ts` — `fetchAvailableExamsForStudent` | Sets `can_start: false`, `termination_hold_active: true`, and `availability_status: 'awaiting_retake_authorization'` when held. |
| `src/app/(dashboard)/student/exams/[id]/page.tsx` | Server-renders hold banner and disables/hides start controls when held. |
| `src/actions/integrity.ts` — `authorizeAdditionalExamAttempt` | Checks `requireInstructor`, `verifyDepartmentAuthorization`, student role, locks `profiles` row `FOR UPDATE`, checks `evalState.canAuthorizeRetake`, enforces `matched.id === evalState.latestTerminatedAttemptId` whenever `evalState.terminationHoldActive`, clamps unlimited-exam termination grants to `+1`, prevents concurrent duplicates, and logs to `admin_activity_logs`. |
| `src/actions/integrity.ts` — `revokeRetakeAuthorization` | Admin-only, locks student and grant rows `FOR UPDATE`, rejects revoking grants when a newer `attemptNumber > sourceAttempt.attemptNumber` exists or limited-exam usage exceeds post-revocation capacity. |

**Cross-scope & concurrency guarantees:**
- Grants are scoped to `(student_id, exam_id, source_attempt_id)`.
- Student-row `FOR UPDATE` locking serializes simultaneous `startExamAttempt` calls and simultaneous `authorizeAdditionalExamAttempt` calls.
- Revoking an unused grant immediately re-enforces the termination hold on the next `startExamAttempt` call.

---

## 6. Data Integrity

- Original `exam_attempts` rows remain immutable (`status = 'terminated'`, `violation_count = 3`, `termination_reason`, `submitted_at` untouched).
- `exam_violation_events` rows remain untouched and ordered chronologically.
- Authorized retakes always insert a new attempt row with incremented `attempt_number` and a new UUID.
- `exam_retake_authorizations` records remain immutable except for revocation metadata (`revoked_at`, `revoked_by`, `revoked_by_name`, `revoked_by_email`, `revocation_reason`) on unused grants.
- Every authorization and revocation writes an entry to `admin_activity_logs` including `wasTerminationHold`, `sourceAttemptId`, `additionalAttempts`, staff actor metadata, and mandatory reason (5–500 characters).

---

## 7. Database Impact

- **Schema changes / migrations required:** **None.** Existing `exam_attempts` and `exam_retake_authorizations` columns (`source_attempt_id`, `additional_attempts`, `revoked_at`, etc.) fully support Phase 2.
- **Production DB (`exitexam_prep`):** Zero writes, zero migrations, zero DDL. Verified read-only before and after `verify-phase2-retake-authorization.mjs` (`terminated_attempts`, `total_attempts`, and `retake_grants` snapshot counts identical).
- **Test DB (`exitexam_migration_test`):** All automated mutation tests ran strictly with `MYSQL_DATABASE=exitexam_migration_test` and cleaned up their synthetic rows afterward.

---

## 8. Test Evidence

### Static Checks

| Command | Result |
|---|---|
| `npm run lint` | Exit `0` — `No ESLint warnings or errors` |
| `npx tsc --noEmit` | Exit `0` |
| `npm run build` | Exit `0` — optimized production build succeeded (`next build`, Next.js 15.5.31) |
| `git diff --check` | Exit `0` |

### Automated Verification Suites (all run with `MYSQL_DATABASE=exitexam_migration_test`)

| Script | Result | Exit Code |
|---|---|---|
| `scripts/verify-phase2-retake-authorization.mjs` | **28 passed, 0 failed** | `0` |
| `scripts/verify-phase17-ui.mjs` | **8 passed, 0 failed** | `0` |
| `scripts/verify-phase18-direct-registration.mjs` | **17 passed, 0 failed** | `0` |
| `scripts/verify-phase13-profiles.mjs` | **17 passed, 0 failed** | `0` |
| `scripts/verify-phase4-better-auth.mjs` | **30 passed, 0 failed** | `0` |
| `scripts/verify-phase11-policy-and-auth.mjs` | **30 passed, 0 failed** (re-run after fixing `student` → `student1` typo in the updated test block) | `0` |
| `scripts/verify-phase12-complete.mjs` | **56 passed, 0 failed** | `0` |

**Total:** **186 passed, 0 failed.**

### Visual QA Limitation

No interactive Chrome browser automation was available on `srsadmin1` (`DevToolsActivePort` unavailable in prior check). Student SSR HTML (`Retake Authorization Required` badge/banner and hidden `Retake Examination` button) was verified directly over HTTP in `verify-phase2-retake-authorization.mjs`, and visual layout/theme inspection in a real browser remains a manual verification item before production deployment.

---

## 9. Git Evidence

- **Branch:** `deployment/next15-security-upgrade`
- **Starting / Current `HEAD` Commit:** `79fe9f51ddaa2a9fe1b7f9d4dc71010e8ce608b7` (no new commit created)
- **Diff stat (12 modified tracked files):** `623 insertions(+), 165 deletions(-)`
- **New Phase 2 files (untracked):**
  - `scripts/verify-phase2-retake-authorization.mjs`
  - `docs/PHASE_2_RETAKE_AUTHORIZATION_IMPLEMENTATION_REPORT.md` (renamed from typo `PHASE_2_RETREAT_AUTHORIZATION_IMPLEMENTATION_REPORT.md`)
- **Pre-existing untracked files preserved untouched:**
  - `docs/PHASE_1_SECURITY_AUDIT_REPORT.md`
  - `drizzle.config.mysql.ts.pre-migration-20261219_182756`
  - `src/db/mysql.ts.pre-migration-20261219_182756`
  - `scripts/_test-seed.mjs.before-auth-diagnostic-20261219_185209`
  - `scripts/verify-phase17-ui.mjs.before-auth-diagnostic-20261219_185209`
  - `scripts/verify-phase17-ui.mjs.before-db-target-fix-20261219_185649`
  - `et -o pipefail`, `pipefail`
- **Production deployment:** **NOT performed.** `exitexam-prep.service` was not restarted, `.env.local` was not modified, no GitHub push occurred, and no production DB write was executed. *(Note: `npm run build` regenerated local `.next/` output during verification; the live service remains un-restarted.)*

---

## 10. Remaining Issues

1. **Legacy Phase 2+ items intentionally out of scope:**
   - **Phase 3 (F-06):** Configurable student result review flags (`exams` additive columns + server-side DTO filtering).
   - **Phase 4:** Consistent Exam Room Times New Roman typography parity across exam and review views.
   - **Phase 5 (F-02, F-03, F-04, F-05):** 15-min Admin/Instructor & 30-min Student inactivity timeout, non-persistent session cookies, `updateUserRole` session revocation, password policy & durable login lockout, HTTP security headers/CSP/TLS, legacy `requestRegistrationOtp` cleanup.
2. **Existing historical terminated attempts in production:** Once Phase 2 is deployed, the 2 currently terminated production attempts on unlimited-attempt exams will immediately require explicit Admin or assigned Instructor authorization before those students can start another attempt.
3. **Interactive visual QA:** Manual spot-check in a browser of the updated **Authorize Retake** button/modal, `Awaiting Retake Authorization` / `Retake Authorized` / `Consumed` badges, and student instructions banner in both light and dark modes is recommended during deployment acceptance.
4. **Test runner note:** Legacy `verify-phase4`, `verify-phase11`, `verify-phase12`, and `verify-phase13` scripts still rely on the caller passing `MYSQL_DATABASE=exitexam_migration_test` in the environment.

---

## 11. Phase 3 Handoff

No breaking dependencies exist between Phase 2 and Phase 3. When Phase 3 (Configurable Student Result Review) begins:

- Keep `evaluateRetakeAuthorizationState` and the termination-hold enforcement untouched.
- Note that students whose attempts are `terminated` currently see `/student/results/[attemptId]` showing termination reason and score summary (no correct answers leaked prior to Phase 3). Ensure Phase 3's configurable answer-review policy applies cleanly to both `submitted`/`expired` and `terminated` attempts without exposing correct answers or explanations when review flags are disabled.
- Wait for explicit Phase 2 consolidated final review and sign-off before starting Phase 3.

---

## Phase 2 Final Review and Acceptance

**Review Date:** 2026-12-21  
**Reviewer:** Consolidated independent code, test, and safety audit  
**Report Filename Correction:** Renamed `docs/PHASE_2_RETREAT_AUTHORIZATION_IMPLEMENTATION_REPORT.md` → `docs/PHASE_2_RETAKE_AUTHORIZATION_IMPLEMENTATION_REPORT.md` and updated the self-reference above.

### 1. Final Findings & Narrow Fixes Applied During Review

No blocking defects remain. Three narrowly scoped defects were discovered during final review and fixed immediately inside this review pass:

1. **One-time grant clamp on terminated limited-attempt exams (`src/actions/integrity.ts`, `ExamIntegrityReviewPanel.tsx`, `IntegrityCenterClient.tsx`):**
   - *Before:* `effectiveGrantedCount` clamped to `1` only when `allowUnlimitedAttempts && terminationHoldActive`, allowing a caller or modal selection to grant `2..10` attempts on a *terminated limited-attempt* exam.
   - *Fix:* Clamped **all** termination-linked grants (`evalState.terminationHoldActive ? 1 : additionalAttempts`) strictly to `+1` one-time attempt across both unlimited- and limited-attempt exams, and updated both staff modals to replace the multi-attempt `<select>` with the single-pass notice whenever `terminationHoldActive` is `true` (non-terminated limited-attempt capacity grants remain unchanged).
   - *Test added:* `verify-phase2-retake-authorization.mjs` Check `9` now passes `additionalAttempts: 5` on a terminated limited-attempt exam and asserts `additionalAttempts === 1` and `newEffectiveMaxAttempts === 2`.
2. **Legacy `sourceAttemptId === null` consumption guard in `revokeRetakeAuthorization` (`src/actions/integrity.ts`):**
   - *Before:* On `allowUnlimitedAttempts` exams, if a legacy grant lacked `sourceAttemptId`, `revokeRetakeAuthorization` skipped consumption checking.
   - *Fix:* Added a timestamp-aligned check matching `evaluateRetakeAuthorizationState` so any legacy grant created at/after a terminated attempt that already has a subsequent `attemptNumber` cannot be revoked as unused.
3. **Stale expectation and hardcoded fixture count in `scripts/verify-phase16-advanced-controls.mjs` (Check `3.4` and final safety check):**
   - *Before (Check `3.4`):* Still expected a terminated student on an unlimited-attempt exam to start Attempt #3 without staff authorization (the exact F-01 bug Phase 2 closes).
   - *Fix (Check `3.4`):* Updated Check `3.4` to assert Attempt #3 is blocked before grant, Admin authorizes Attempt #3 with `sourceAttemptId`, Attempt #3 starts and submits cleanly, and all historical results remain intact.
   - *Before (Safety check):* Hardcoded `fixtures.length === 5` for five legacy workstation accounts (`admin@test.local`, `instructor@test.local`, `student1@test.local`, `student2@test.local`, `suspended@test.local`) rather than verifying actual preservation of pre-existing accounts in `exitexam_migration_test`.
   - *Fix (Safety check):* Replaced the hardcoded count with a pre/post exact snapshot comparison of all pre-existing `profiles` rows (`id`, `email`, `role`, `account_status`) in `exitexam_migration_test`, matching and strengthening the `verify-phase12` pattern without weakening coverage or seeding production/test data.

### 2. Verified Termination Enforcement Behavior

- **Sole attempt creation path:** Repository-wide grep confirmed `src/actions/attempts.ts:248` (`startExamAttempt`) is the **only** `insert(examAttempts)` call in `src/`.
- **All `.update(examAttempts)` calls verified:** Only `src/lib/db/student-exams.ts` lines `455` (finalizing `in_progress` → `submitted`/`expired`), `1198` (Strike-3 `in_progress` → `terminated`), and `1258` (Strike 1/2 `violationCount`/`integrityStatus` updates). None can reopen a terminated attempt.
- **Exam-room route verified:** `src/app/(exam-room)/student/exams/[id]/take/page.tsx` calls `getSafeExamRoomSession(examId)`, which delegates to `resolveStudentAttemptForExam` and `getActiveAttemptSession`, redirecting terminated attempts straight to `/student/results/[attemptId]`.
- **No bypass via API routes:** Only `src/app/api/auth/[...all]/route.ts` exists under `src/app/api/`.
- **Uniform enforcement:** `evaluateRetakeAuthorizationState` governs `startExamAttempt`, `fetchAvailableExamsForStudent`, `/student/exams/[id]/page.tsx`, `authorizeAdditionalExamAttempt`, and `hydrateIntegrityDataset`. Termination **always** overrides `allow_unlimited_attempts`, while non-terminated students retain unchanged sequential unlimited-attempt behavior.

### 3. One-Time Grant Lifecycle Verification

- **Ownership & linkage:** Every new grant binds strictly to `(student_id, exam_id, source_attempt_id)` where `source_attempt_id` must match `evalState.latestTerminatedAttemptId` during an active hold.
- **Strictly one-time:** Every termination-linked grant (limited or unlimited) is clamped server-side to `additional_attempts = 1` regardless of client payload.
- **No reuse / no permanent exemption:** Once a subsequent attempt with `attemptNumber > sourceAttempt.attemptNumber` exists, `terminationGrantsRemaining` drops to `0`, `isConsumed` is `true`, and `canRevoke` is `false`. Terminating that retake re-engages the hold immediately.
- **Revocation:** Revoking an unused grant sets `revoked_at` and metadata while preserving the grant row; the student is immediately re-blocked on the next start attempt. Consumed grants cannot be revoked (including legacy `sourceAttemptId === null` unlimited-exam grants).
- **Concurrency:** `startExamAttempt`, `authorizeAdditionalExamAttempt`, and `revokeRetakeAuthorization` all acquire InnoDB `FOR UPDATE` locks on the student's `profiles` row inside a transaction, backed by the MySQL unique index `uq_attempt_one_active` on `active_attempt_key`. Simultaneous duplicate grants yield strictly 1 grant; simultaneous starts yield strictly 1 new attempt.

### 4. Admin & Instructor Authorization Verification

- **Admin:** Full cross-department integrity review, retake authorization, and unused-grant revocation (`requireAdmin`).
- **Instructor:** Integrity review and retake authorization strictly limited to assigned departments via `verifyDepartmentAuthorization`. Cross-department requests and revocation attempts are rejected server-side.
- **Student / Unauthenticated:** Rejected on both `authorizeAdditionalExamAttempt` and `revokeRetakeAuthorization`.
- **UI/server parity:** **Authorize Retake** button `disabled` state binds strictly to `!att.studentStats.canAuthorizeRetake` (which also requires `isLatestAttempt` on the review rows), eliminating the unlimited-attempt deadlock without relaxing any permission check.

### 5. Data Preservation Evidence

- Verified in `verify-phase2-retake-authorization.mjs` Check `14` and `verify-phase12-complete.mjs` Check `10.12`/`10.13`: original terminated attempts retain `status = 'terminated'`, `violation_count = 3`, `termination_reason`, and all 3 `exam_violation_events` rows; `admin_activity_logs` records `exam_retake_authorize` (with `wasTerminationHold`, `sourceAttemptId`, staff actor, and reason) and `exam_retake_revoke`.
- Verified `exitexam_prep` read-only snapshot unchanged: `{"unlimited_exams":2,"total_attempts":11,"terminated_attempts":2,"retake_grants":0,"audit_logs":117}`.

### 6. Test Quality & Verification Results (Re-run After Final-Review Fixes)

`scripts/verify-phase2-retake-authorization.mjs` compiles and invokes the real TypeScript server actions and DB helpers against a live `next start` server and isolated MySQL database `exitexam_migration_test` (with a hard `SELECT DATABASE() === 'exitexam_migration_test'` guard and `exitexam_prep` read-only snapshot comparison). It tests real Better Auth sessions, real `FOR UPDATE` transactions, real SSR HTML responses, and full row cleanup.

`scripts/verify-phase11-policy-and-auth.mjs` (lines 809–839) and `scripts/verify-phase16-advanced-controls.mjs` (Check `3.4`) were legitimately updated to reflect the mandatory Phase 2 rule (terminated attempt blocks retake until authorized staff issues a grant).

| Command / Suite | Result | Exit Code |
|---|---|---|
| `npm run lint` | `No ESLint warnings or errors` | `0` |
| `npx tsc --noEmit` | Clean | `0` |
| `npm run build` | Optimized production build succeeded (Next.js 15.5.31) | `0` |
| `git diff --check` | Clean | `0` |
| `verify-phase2-retake-authorization.mjs` | **28 passed, 0 failed** | `0` |
| `verify-phase17-ui.mjs` | **8 passed, 0 failed** | `0` |
| `verify-phase18-direct-registration.mjs` | **17 passed, 0 failed** | `0` |
| `verify-phase13-profiles.mjs` | **17 passed, 0 failed** | `0` |
| `verify-phase4-better-auth.mjs` | **30 passed, 0 failed** | `0` |
| `verify-phase11-policy-and-auth.mjs` | **30 passed, 0 failed** | `0` |
| `verify-phase12-complete.mjs` | **56 passed, 0 failed** | `0` |
| `verify-phase16-advanced-controls.mjs` | **23 passed, 0 failed** (re-run after replacing hardcoded 5-account workstation fixture assumption with pre/post exact snapshot comparison) | `0` |

### 7. Exact Changed Files & Git State

- **Branch:** `deployment/next15-security-upgrade`
- **Starting / Current `HEAD`:** `79fe9f51ddaa2a9fe1b7f9d4dc71010e8ce608b7` (nothing committed or pushed)
- **Modified tracked files (13; `645 insertions(+), 167 deletions(-)`):**
  - `src/lib/exam-integrity.ts`
  - `src/types/database.types.ts`
  - `src/actions/attempts.ts`
  - `src/actions/integrity.ts`
  - `src/lib/db/student-exams.ts`
  - `src/lib/db/exam-integrity-review.ts`
  - `src/components/exams/ExamIntegrityReviewPanel.tsx`
  - `src/components/exams/IntegrityCenterClient.tsx`
  - `src/app/(dashboard)/student/exams/[id]/page.tsx`
  - `src/app/(dashboard)/student/exams/[id]/ExamInstructionsClient.tsx`
  - `src/app/(dashboard)/student/exams/StudentExamsClient.tsx`
  - `scripts/verify-phase11-policy-and-auth.mjs`
  - `scripts/verify-phase16-advanced-controls.mjs`
- **New Phase 2 untracked files (2):**
  - `scripts/verify-phase2-retake-authorization.mjs`
  - `docs/PHASE_2_RETAKE_AUTHORIZATION_IMPLEMENTATION_REPORT.md`
- **Pre-existing untracked files preserved untouched (8):**
  - `docs/PHASE_1_SECURITY_AUDIT_REPORT.md`
  - `drizzle.config.mysql.ts.pre-migration-20261219_182756`
  - `src/db/mysql.ts.pre-migration-20261219_182756`
  - `scripts/_test-seed.mjs.before-auth-diagnostic-20261219_185209`
  - `scripts/verify-phase17-ui.mjs.before-auth-diagnostic-20261219_185209`
  - `scripts/verify-phase17-ui.mjs.before-db-target-fix-20261219_185649`
  - `et -o pipefail`
  - `pipefail`

### 8. Remaining Non-Blocking Limitations

- **Browser visual QA:** Interactive Chrome automation is unavailable on `srsadmin1`; SSR HTML assertions passed, and manual browser visual verification (light/dark themes) is recommended during deployment acceptance.
- **Production historical holds:** Deploying Phase 2 will immediately place the 2 existing terminated attempts in `exitexam_prep` under retake authorization hold until staff approves them.
- **Deferred phases (out of scope):** Phase 3 (configurable result review), Phase 4 (Exam Room typography parity), Phase 5 (session inactivity policy, cookies, role-change revocation, security headers/CSP/TLS, durable login lockout).

### 9. Production Safety Confirmation

- No commit or push performed.
- No production deployment performed.
- No production database write, migration, or DDL executed.
- No systemd service restart or `.env.local` modification performed.
- Phase 3 has **not** been started.

**PHASE 2 ACCEPTED**
