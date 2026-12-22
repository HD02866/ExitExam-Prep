# Phase 1 — Comprehensive Authentication, Authorization & Production Security Audit

**Project:** ExitExam Prep (`srsadmin1` / `/home/srsadmin/exam-prep-deploy`)  
**Branch:** `deployment/next15-security-upgrade`  
**Commit Audited:** `79fe9f51ddaa2a9fe1b7f9d4dc71010e8ce608b7` (`feat(ui): improve dashboard consistency and exam typography`)  
**Audit Date:** 2026-12-21  
**Audit Mode:** Strictly read-only (zero application, schema, env, service, or database mutations; zero secrets exposed)

---

## 1. Executive Summary

ExitExam Prep has a strong server-side authorization foundation: every examined mutation goes through authenticated Next.js Server Actions backed by database-authoritative Better Auth sessions (`cookieCache: { enabled: false }`), Drizzle ORM parameterized queries, InnoDB row locking on exam/attempt/retake/violation transitions, and strict student-safe projections that **do not leak correct answers or explanations** during or after examinations.

However, the audit identified **four priority gaps** that must be addressed before high-stakes or university-wide production operation:

1. **HIGH — Retake Authorization Deadlock & Unlimited-Attempt Bypass (Finding F-01):** Both published exams in `exitexam_prep` have `allow_unlimited_attempts = 1`. The UI disables **Authorize Retake** and `authorizeAdditionalExamAttempt` rejects requests when `allowUnlimitedAttempts` is `true` — yet `startExamAttempt` allows a **terminated** student to immediately start a fresh attempt without staff approval when `allowUnlimitedAttempts` is `true`.
2. **HIGH — Persistent 7-Day Sessions & Missing Role-Specific Inactivity Timeouts (Finding F-02):** Better Auth currently uses a global 7-day `expiresIn` and sets a persistent `Max-Age` cookie. Neither the 15-minute Admin/Instructor nor the 30-minute Student inactivity policy is implemented. All 9 session rows in `exitexam_prep` are currently unexpired.
3. **HIGH — Plaintext HTTP LAN Deployment & Missing Security Headers (Finding F-03):** Production serves `http://10.140.18.57` over HTTP with `useSecureCookies = false` and emits zero security headers (`Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`), while exposing `X-Powered-By: Next.js` and `Server: Apache/2.4.66 (Ubuntu)`.
4. **MEDIUM — Role Changes Do Not Revoke Active Sessions (Finding F-04), Weak Password/Login Lockout Defaults (Finding F-05), and Missing Configurable Answer Review Controls (Finding F-06).**

**Overall Readiness:** Suitable for controlled LAN testing/pilot; **NOT yet ready for high-stakes university-wide or national-scale exams** until HTTPS, security headers, the role-specific inactivity session policy, and termination/retake rules (Phases 2–5) are completed.

---

## 2. Existing Architecture

| Layer | Implementation (Verified) |
|---|---|
| **Framework & Runtime** | Next.js `15.5.31` (App Router, `next-server` PID `26647` managed by `exitexam-prep.service`, bound strictly to `127.0.0.1:3000`). |
| **Reverse Proxy** | Apache `2.4.66` listening on `*:80` (`ServerName 10.140.18.57`), proxying to `127.0.0.1:3000` with `RequestHeader set X-Real-IP "expr=%{REMOTE_ADDR}"` and `X-Forwarded-Proto "http"`. |
| **Database** | MySQL (`127.0.0.1:3306`, `MYSQL_SSL=false`), database `exitexam_prep`: **24 tables**, **8 applied Drizzle migrations** (includes `contact_submissions`). |
| **Authentication** | Better Auth `1.7.29` (`src/lib/auth.ts`) with `drizzleAdapter(mysqlDb, { provider: 'mysql', transaction: false })`, `username()` plugin, `nextCookies()` plugin, single API route `src/app/api/auth/[...all]/route.ts`. Direct `/sign-up/*` is disabled (`disableSignUp: true` + `databaseHooks.user.create.before` throwing `FORBIDDEN`). |
| **Session Storage** | DB-backed `session` table (`cookieCache.enabled: false`), cookie prefix `exitexam`, `httpOnly: true`, `sameSite: 'lax'`, `path: '/'`. `useSecureCookies` is `false` on HTTP origin. |
| **Auth Guards & RBAC** | Edge `src/middleware.ts` performs lightweight cookie-presence redirect on `/admin`, `/instructor`, `/student`. Authoritative DB validation, `account_status === 'active'`, role checks, and `mustChangePassword` enforcement execute in Node.js via `requireLayoutProfile`, `requireAuth`, `requireAdmin`, `requireInstructor`, `requireStudent`, and `requireStudentExamCaller` (`src/lib/auth-helpers.ts`, 147 guard references across `src/actions/` and `src/app/`). |
| **Registration & Recovery** | Direct student registration in `src/actions/auth.ts` enforces advisory-locked durable rate limits before `hashPassword`, creates `emailVerified: false`, strictly `role: 'student'`, `account_status: 'active'`, stores HMAC-hashed single-use recovery code, and verifies DB session + propagated cookie before redirecting to `/student`. |
| **Exam & Attempt Engine** | `src/actions/attempts.ts`, `src/lib/db/student-exams.ts`, `src/actions/integrity.ts`, `src/lib/exam-integrity.ts`. Row-locked InnoDB transactions enforce attempt ownership, `deadline_at`, unique active attempt (`uq_attempt_one_active` virtual column), 3-strike termination (`status = 'terminated'`), idempotent scoring, and department-scoped instructor access. |

### Verified Read-Only Production Snapshot (`exitexam_prep`)
- Tables: `24` (`contact_submissions` present), `__drizzle_migrations`: `8`.
- Published exam configs: `2` exams, both with `allow_unlimited_attempts = 1` and `max_attempts = 1`.
- Attempt distribution: `submitted/clean = 7`, `submitted/warned = 1`, `expired/warned = 1`, `terminated/terminated = 2`.
- Retake grants (`exam_retake_authorizations`): `0`.
- Sessions: `9` total, `9` unexpired.

---

## 3. Security & Functional Findings

### F-01 — Terminated-Student Retake Authorization Deadlock & Unlimited-Attempt Bypass
- **Severity:** **HIGH** *(Functional blocker + exam-integrity flaw)*
- **Affected Files:**
  - `src/components/exams/ExamIntegrityReviewPanel.tsx` (`lines 202–216`)
  - `src/components/exams/IntegrityCenterClient.tsx` (`lines 322–336`)
  - `src/actions/integrity.ts` (`authorizeAdditionalExamAttempt`, `lines 124–128`)
  - `src/actions/attempts.ts` (`startExamAttempt`, `lines 207–220`)
- **Observed Behavior:** Both published exams in `exitexam_prep` have `allow_unlimited_attempts = 1`. The UI disables **Authorize Retake** whenever `allowUnlimitedAttempts` (or `hasActiveAttempt`) is `true`, and the Server Action independently rejects the call. Simultaneously, `startExamAttempt` skips attempt-limit enforcement whenever `isUnlimited === true` and does **not** require staff authorization after a `terminated` attempt.
- **Evidence:** Direct read-only query of `exitexam_prep` confirmed both terminated attempts (`status = 'terminated'`, `violation_count = 3`, `active_count = 0`) belong to exams with `allow_unlimited_attempts = 1`.
- **Impact:** Administrators/instructors cannot record an auditable retake authorization for terminated students on unlimited-attempt exams, while terminated students on those exams can immediately start a new attempt without staff review.
- **Recommended Correction (Phase 2):** Decouple **termination hold / post-termination retake gate** from `allow_unlimited_attempts`: require explicit Admin or department-scoped Instructor retake authorization (with actor, timestamp, and reason, preserving termination/violation history permanently) before a student whose latest attempt is `terminated` may start a new attempt — even when `allow_unlimited_attempts = 1`.

### F-02 — Persistent 7-Day Session Cookies & No Role-Specific Inactivity Timeout
- **Severity:** **HIGH**
- **Affected Files:** `src/lib/auth.ts` (`lines 102–125`), `src/lib/auth-helpers.ts` (`getCurrentSession`)
- **Observed Behavior:** Better Auth is configured with global `expiresIn: 60 * 60 * 24 * 7` (7 days) and `updateAge: 60 * 60 * 24` (1 day). Better Auth applies `maxAge: options.session?.expiresIn` to the `exitexam.session_token` cookie (`node_modules/better-auth/dist/cookies/index.mjs:49,97,173`), creating a **persistent 7-day cookie** rather than a non-persistent session cookie. There is no role-specific inactivity timeout.
- **Impact:** Unattended Admin/Instructor browsers stay authenticated for up to 7 days (target: **15 min** inactivity), and Student browsers for up to 7 days (target: **30 min** inactivity), violating the mandatory session policy — especially risky on shared university lab computers.
- **Recommended Correction (Phase 5):** See Section 4 for the full safe implementation design (non-persistent cookies + server-side `last_activity_at` enforcement by role).

### F-03 — Plaintext HTTP LAN Deployment & Missing Security Headers
- **Severity:** **HIGH** *(for university-wide / high-stakes exams)*
- **Affected Files / Config:** `next.config.mjs`, `/etc/apache2/sites-enabled/exitexam-prep.conf`, `src/lib/auth.ts` (`lines 36, 114`), `.env.local` (`BETTER_AUTH_URL=http://10.140.18.57`)
- **Observed Behavior:**
  - Live `curl -sI http://10.140.18.57/login` confirmed plaintext HTTP with `useSecureCookies = false` (no `Secure` flag on session cookies).
  - Response lacks `Content-Security-Policy`, `X-Frame-Options` (`frame-ancestors`), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and HSTS (not applicable until HTTPS).
  - Leaks `X-Powered-By: Next.js` and `Server: Apache/2.4.66 (Ubuntu)`.
- **Impact:** Credentials, recovery codes, passwords, and session tokens traverse the LAN unencrypted and are vulnerable to passive sniffing, session hijacking, and clickjacking.
- **Recommended Correction (Phase 5):** Terminate TLS at Apache (internal university CA or trusted cert) with HTTP→HTTPS redirect, HSTS, `useSecureCookies: true`, `poweredByHeader: false`, `ServerTokens Prod` / `ServerSignature Off`, and add hardened security headers + CSP (accounting for the inline pre-paint theme script in `src/app/layout.tsx:23` via hash or nonce).

### F-04 — `updateUserRole` Does Not Revoke Existing Active Sessions
- **Severity:** **MEDIUM**
- **Affected File:** `src/actions/users.ts` (`updateUserRole`, `lines 430–518`)
- **Observed Behavior:** `updateUserStatus` (`lines 575–587`) deletes all `session` rows immediately on suspension/deactivation (verified). In contrast, `updateUserRole` updates `profiles.role` and clears `instructor_departments` when demoting to student, **without deleting active `session` rows**.
- **Impact:** Although DB-backed `getCurrentProfile()` immediately applies the new role on subsequent requests (limiting privilege escalation), a demoted or promoted user retains their pre-change session token until expiry.
- **Recommended Correction (Phase 5):** Delete all `session` rows for `userId` inside the `updateUserRole` transaction (matching `updateUserStatus`) and log `revokedSessions` in the audit record.

### F-05 — Weak Password Minimum & High Login Brute-Force Rate Budget
- **Severity:** **MEDIUM**
- **Affected Files:** `src/lib/auth.ts` (`lines 80–97`), `src/actions/auth.ts` (`loginUser`, `lines 362–443`)
- **Observed Behavior:**
  - `minPasswordLength` is `6` across Better Auth, registration, and admin temporary passwords.
  - Better Auth's in-memory rate limit allows `/sign-in/*` at `max: 20` per `10s` (= 120 attempts/min per IP) with no durable per-account failed-login tracking or progressive lockout.
  - In-memory rate limiting resets on service restart and is not shared across multiple workers.
- **Impact:** Short passwords combined with 120 login guesses/min/IP weaken defense against targeted credential guessing, especially for Admin/Instructor accounts.
- **Recommended Correction (Phase 5):** Raise minimum password length (e.g., ≥ 10–12 for staff, ≥ 8–10 for students without breaking existing logins), tighten `/sign-in/*` limits, and add durable per-identifier failed-login throttling.

### F-06 — No Configurable Student Answer/Result Review Policy
- **Severity:** **MEDIUM** *(Required feature gap)*
- **Affected Files:** `src/db/schema/mysql/exams.ts`, `src/lib/db/student-exams.ts`, `src/app/(dashboard)/student/results/[attemptId]/page.tsx`
- **Observed Behavior:** Correct answers are safely withheld today (zero leakage), **but** `exams` has no policy columns to let Admin/Instructor toggle question review, submitted answers, correctness flags, or correct answers per exam.
- **Recommended Correction (Phase 3):** See Section 6.

### F-07 — `src/actions/auth.ts` Retains Legacy Registration OTP Code Path
- **Severity:** **LOW**
- **Affected File:** `src/actions/auth.ts` (`requestRegistrationOtp`, `lines 134–177`)
- **Observed Behavior:** Although the UI uses direct registration without OTP, `requestRegistrationOtp` remains exported as a Server Action (still guarded by email-provider check, validation, and rate limits). Existing email verification (`requestOwnEmailVerification`, `confirmOwnEmailVerification`) is intentional and preserved.
- **Impact:** Minor dead/duplicate surface area; fails closed when email is unconfigured.
- **Recommended Correction (Phase 5):** Document or explicitly guard `requestRegistrationOtp` behind an env flag if OTP registration is retired.

### F-08 — Inline Theme Script Compatibility with Strict CSP
- **Severity:** **LOW**
- **Affected File:** `src/app/layout.tsx` (`line 23`)
- **Observed Behavior:** Uses `dangerouslySetInnerHTML` with a static, zero-user-input pre-paint dark-mode script (no XSS risk today).
- **Impact:** A strict `Content-Security-Policy` omitting `'unsafe-inline'` will block this script unless a SHA-256 hash or per-request nonce is supplied.
- **Recommended Correction (Phase 5):** Add the script's SHA-256 hash (or nonce via middleware) to CSP `script-src`.

### F-09 — Client-Side Integrity Signal Trust Boundary
- **Severity:** **LOW / INFORMATIONAL**
- **Affected Files:** `src/app/(exam-room)/student/exams/[id]/take/ExamRunnerClient.tsx`, `src/actions/attempts.ts` (`recordActiveExamViolation`), `src/lib/db/student-exams.ts` (`recordViolationForAttempt`)
- **Observed Behavior:** Server enforces enum validation, deduplication (`uq_violation_attempt_client_evt`), anti-flood caps (`10/10s`, `100/attempt`), ownership, deadline, and atomic 3-strike termination (`status = 'terminated'`). However, tab-switch/blur/fullscreen events originate from browser JS listeners.
- **Impact:** Standard web-exam limitation: a technically sophisticated student could suppress client listeners to avoid triggering strikes. Server-side deadline, ownership, attempt-count, and answer-key protections remain unaffected.
- **Recommended Correction (Phase 5 / Operations):** Pair browser proctoring with physical lab proctoring and optional network restrictions for high-stakes exams.

### F-10 — `middleware.ts` Performs Cookie-Presence Check Only
- **Severity:** **INFORMATIONAL**
- **Affected File:** `src/middleware.ts` (`lines 31–40`)
- **Observed Behavior:** Edge middleware checks only for the presence of an `exitexam.session_token` cookie, intentionally deferring authoritative DB session, `account_status`, and role checks to Node.js layouts and Server Actions.
- **Impact:** Not a bypass (verified: forged/expired/revoked/suspended cookies are rejected by layouts and actions), though a forged cookie reaches Node.js SSR before redirect.

### F-11 — Dependency Audit (`npm audit --omit=dev`)
- **Severity:** **INFORMATIONAL**
- **Observed Behavior:** `0 critical`, `0 high`, `0 low`, **`4 moderate`** (`drizzle-kit` → `@esbuild-kit/*` → `esbuild` dev-server CORS advisory). Runtime Next.js/Better Auth/MySQL2/React dependencies show zero reported vulnerabilities in this audit.
- **Note:** `drizzle-kit` is listed under `devDependencies`; review during Phase 5 maintenance.

### F-12 — Pre-Existing Untracked Backup & Stray Files
- **Severity:** **INFORMATIONAL**
- **Observed Behavior:** 7 untracked files remain in the repo root and `scripts/` (`*.pre-migration-*`, `*.before-*`, `et -o pipefail`, `pipefail`). None contain secrets verified in git tracking; should be archived/cleaned outside git commits.

### F-13 — In-Memory Contact IP Rate Limit & Unset `NODE_ENV` in `.env.local`
- **Severity:** **LOW**
- **Affected Files:** `src/actions/contact.ts`, `.env.local`
- **Observed Behavior:** Guest contact per-email rate limiting is durable in MySQL (`contact_submissions`), while per-IP/global burst limiting is in-memory. `NODE_ENV` is `<unset>` in `.env.local` (Next.js `next start` sets production mode internally; still recommended explicitly in systemd unit).

---

## 4. Session Policy Gap Analysis

| Requirement | Current Implementation | Target Policy | Gap |
|---|---|---|---|
| Admin inactivity timeout | 7 days global (`expiresIn`) | **15 minutes** | **FAIL** |
| Instructor inactivity timeout | 7 days global (`expiresIn`) | **15 minutes** | **FAIL** |
| Student inactivity timeout | 7 days global (`expiresIn`) | **30 minutes** | **FAIL** |
| Non-persistent cookies | `maxAge = 7d` (`expiresIn`) | Session cookie (no `Max-Age`/`Expires`) | **FAIL** |
| Server-side inactivity enforcement | Only static `expiresAt` | Server validates idle delta on every request | **FAIL** |
| No silent restoration | Cookie persists across browser restart | Expired session deleted server-side; fresh login required | **FAIL** |
| Immediate logout/suspension revocation | DB `session` delete (`cookieCache: false`) | Same | **PASS** |
| Role-change session revocation | **Not deleted** in `updateUserRole` | Delete sessions on role change | **PARTIAL** |

### Recommended Safe Implementation Design (for Phase 5)
1. **Additive schema column on `session`:** Add `last_activity_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP` (indexed if desired; backfill from `updated_at`/`created_at`). Optionally add `absolute_expires_at` (e.g., 8–12 hours hard cap so continuous activity cannot hold a session forever).
2. **Non-persistent cookies:** Strip `Max-Age` and `Expires` from `exitexam.session_token` cookie on `Set-Cookie` (either via Better Auth's `dontRememberMe` / `disableSessionRefresh` + custom cookie middleware/hook so cookies are true browser-session cookies).
3. **Centralized server-side idle check in `getCurrentSession()` / `getCurrentProfile()` (`src/lib/auth-helpers.ts`):**
   - Look up `session` + `profiles.role` + `profiles.account_status`.
   - Compute `idleLimitMs = (role === 'student' ? 30 : 15) * 60_000`.
   - If `now - last_activity_at > idleLimitMs` (or `now > absolute_expires_at`): **atomically delete the `session` row** (`DELETE FROM session WHERE id = ?`) and return `null` (forcing fresh login on every page, layout, API, and Server Action).
   - **Throttled touch to avoid race conditions / write amplification:** Update `last_activity_at = now` only when `now - last_activity_at >= 60_000` (conditional `UPDATE session SET last_activity_at = ? WHERE id = ? AND last_activity_at < ?`), so concurrent requests and multi-tab bursts remain race-free and never cause hot-row contention.
   - **Distinguish background polls from user activity:** Do **not** let automated background polling / passive session-check endpoints reset `last_activity_at`. Inside an active Exam Room, answering/flagging/submitting legitimately extends the 30-min student session.
   - **Disable Better Auth's blind 1-day auto-refresh** (`updateAge: expiresIn` or handle expiration solely via the authoritative idle check) so Better Auth never silently extends an inactive session.
4. **Clear `exitexam.session_token` cookie** when an expired session is rejected, and redirect cleanly to `/login?reason=session_expired`.

---

## 5. Retake Authorization Root Cause

- **Frontend disabled condition:**
  - `src/components/exams/ExamIntegrityReviewPanel.tsx:203-206`
  - `src/components/exams/IntegrityCenterClient.tsx:323-326`
  - Exact expression: `disabled={att.studentStats.hasActiveAttempt || att.studentStats.allowUnlimitedAttempts}`
- **Backend independent rejection:**
  - `src/actions/integrity.ts:124-128` (`authorizeAdditionalExamAttempt`)
  - Exact check: `if (examRow.allowUnlimitedAttempts) { return { error: 'This examination already permits unlimited sequential attempts.' }; }`
- **Confirmed trigger in production:** Both published exams in `exitexam_prep` have `allow_unlimited_attempts = 1` (`max_attempts = 1`), and both terminated attempts have `active_count = 0` and `allow_unlimited_attempts = 1`. Thus **both UI and backend** explicitly disable/block retake authorization even though the student is terminated!
- **Note:** `exam_attempts` and `exam_retake_authorizations` database constraints do **NOT** block retake authorization for terminated attempts (schema already has `source_attempt_id`, `authorized_by`, `authorized_by_role`, `reason`, `revoked_at`, etc.).
- **Additional security nuance:** In `src/actions/attempts.ts:212`, `startExamAttempt` allows a student to start a new attempt on an `allow_unlimited_attempts = 1` exam even when their latest attempt is `terminated` — bypassing staff review! Phase 2 should add an explicit **post-termination authorization gate** (e.g., if a student has a `terminated` attempt with no subsequent *active* retake authorization linked to/after it, block `startExamAttempt` until Admin or department-scoped Instructor authorizes a retake!).

---

## 6. Result Review Security Gap

- **Current Answer Protection — VERIFIED SAFE:**
  - During active exams, `fetchStudentSafeQuestions` (`src/lib/db/student-exams.ts:227-269`) selects only `id, examId, questionText, questionOrder, points` and `id, questionId, optionKey, optionText` — **never** `isCorrect`, `correctQuestionId`, or `explanation`.
  - After submission, `student/results/[attemptId]/page.tsx` renders only aggregate score/timestamps/integrity status. Zero answer keys or explanations are sent to the browser.
  - `getQuestionsByExam` (`src/actions/questions.ts:138`) enforces `requireInstructor()` + `verifyDepartmentAuthorization(...)`, blocking students and cross-department instructors.
- **Missing Capability (for Phase 3):**
  - `exams` table (`src/db/schema/mysql/exams.ts`) lacks configurable review flags.
  - Recommended **additive** migration columns on `exams`:
    1. `review_show_questions boolean NOT NULL DEFAULT false`
    2. `review_show_student_answers boolean NOT NULL DEFAULT false`
    3. `review_show_correctness boolean NOT NULL DEFAULT false`
    4. `review_show_correct_answers boolean NOT NULL DEFAULT false`
  - **Server-side DTO filtering rule:** Fetch `isCorrect` / `explanation` **only on the server** and **never serialize** `isCorrect`, `is_correct`, `correctOptionKey`, or `explanation` in the response payload unless the corresponding exam flag is `true` (and only for the owning student's finalized, non-`in_progress` attempt — optionally excluding `terminated` attempts unless explicitly allowed).

---

## 7. Exam Integrity Assessment

| Control | Status | Evidence |
|---|---|---|
| Attempt ownership | **Enforced server-side** | `lockedAttempt.studentId !== profile.id` checked in `saveStudentAnswer`, `evaluateAndFinalizeAttempt`, `toggleQuestionFlagForAttempt`, `recordViolationForAttempt`, `fetchAttemptDetailForStudent`. |
| Deadlines & timer | **Enforced server-side** | `serverNow > deadlineMs` checked inside `FOR UPDATE` transactions; client timer is display-only. |
| Duplicate / concurrent starts | **Enforced at DB + TX** | `profiles` row lock + virtual unique index `uq_attempt_one_active`. |
| Post-submission / post-termination edits | **Blocked server-side** | `status !== 'in_progress'` rejects answer saves, flag toggles, and re-submissions; grading is idempotent. |
| Question/option belonging validation | **Enforced server-side** | Verifies `question.examId === attempt.examId` and `option.questionId === questionId`. |
| Post-termination retake block on unlimited exams | **GAP (F-01)** | `startExamAttempt` bypasses review when `allow_unlimited_attempts = 1`. |
| Exam edits after attempts exist | **Blocked** | `createQuestion` checks `hasExamAttempts(examId)`. |
| Cross-department instructor isolation | **Enforced server-side** | `verifyDepartmentAuthorization` across exams, questions, integrity review, and retake grants. |
| Direct URL / API bypass | **Enforced server-side** | Layouts & actions independently enforce live DB session, role, status, and ownership. |
| Client-side browser integrity events | **Best-effort (inherent)** | Tab-switch/fullscreen/blur rely on client JS (see F-09). |

---

## 8. Production Security Assessment

1. **HTTPS / TLS (HIGH):** Current LAN deployment (`http://10.140.18.57`) sends credentials and cookies in plaintext (`useSecureCookies: false`). Required before real high-stakes or national-scale exams.
2. **HTTP Security Headers & Fingerprinting (HIGH):** Missing CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`; exposes `X-Powered-By: Next.js` and Apache version string.
3. **Database & Port Isolation (PASS):** MySQL (`3306`, `33060`) and Next.js (`3000`) bind strictly to `127.0.0.1` (verified via `ss -tln`). Only SSH (`22`) and Apache (`80`) bind publicly.
4. **Reverse Proxy IP Spoofing Protection (PASS):** Apache sets `RequestHeader set X-Real-IP "expr=%{REMOTE_ADDR}"`, overwriting client-supplied `X-Real-IP`.
5. **SQLi / XSS / Code Exec (PASS):** Drizzle ORM parameterized queries throughout; zero `sql.raw`, `eval`, `new Function`, `innerHTML`, `exec`, or `spawn` in `src/`. Only static theme script uses `dangerouslySetInnerHTML`.
6. **File Uploads (N/A):** No upload endpoints exist.
7. **Audit Logging (GOOD):** Admin actions, terminations, retake authorizations/revocations, role/status changes, and contact deletions log to `admin_activity_logs`. Recursive secret-key sanitization exists (`src/lib/activity-logger.ts`).
8. **Backups, Monitoring & Rate-Limit Durability:** Ensure automated scheduled `mysqldump` backups of `exitexam_prep` with off-host copy, log rotation, and durable DB/Redis rate limits if scaling beyond 1 process.

---

## 9. Phase 2–5 Implementation Plan

| Phase | Scope | Key Findings Addressed |
|---|---|---|
| **Phase 2 — Termination & Retake Authorization** | Allow Admin & department-scoped Instructor to authorize retakes for terminated students **even on `allow_unlimited_attempts = 1` exams**; block terminated students from starting a fresh attempt until an active post-termination authorization exists; preserve full termination & violation history and immutable grant audit records; ensure students cannot self-authorize. | **F-01** |
| **Phase 3 — Configurable Student Result Review** | Add additive exam review columns (`review_show_questions`, `review_show_student_answers`, `review_show_correctness`, `review_show_correct_answers`); add Admin/Instructor UI toggles; implement strictly server-side filtered review DTO & student review page (never sending hidden correct answers/explanations over the wire). | **F-06** |
| **Phase 4 — Consistent Exam Room Times New Roman Typography** | Audit and confirm every Exam Room question element (stem, math/formula blocks, long wrapping text, mobile/desktop `clamp()` sizing, and optional review-mode questions from Phase 3) consistently renders bold **Times New Roman** without overflow or clipping. | Visual/Typography parity |
| **Phase 5 — Consolidated Security Hardening & Verification** | Implement **15-min Admin/Instructor & 30-min Student server-side inactivity timeout + non-persistent cookies**; revoke sessions in `updateUserRole`; tighten password minimum & login rate limiting/lockout; disable/gate legacy `requestRegistrationOtp`; add security headers, CSP (with hash/nonce for `layout.tsx` theme script), `poweredByHeader: false`, Apache hardening; document HTTPS/TLS rollout; add automated tests covering idle timeout, non-persistent cookies, role-change revocation, post-termination retake gate, and answer-review payload filtering. | **F-02, F-03, F-04, F-05, F-07, F-08, F-11, F-13** |

---

## 10. Verification Evidence

### Repository & Environment State (Verified)
- **Git Branch:** `deployment/next15-security-upgrade`
- **Current Commit:** `79fe9f51ddaa2a9fe1b7f9d4dc71010e8ce608b7` (`origin` at `b4f1155`)
- **Working-Tree Status:** Zero tracked modifications; 7 pre-existing untracked backup/stray files preserved untouched (`*.pre-migration-*`, `*.before-*`, `et -o pipefail`, `pipefail`).
- **Running Service:** `exitexam-prep.service` active (running) since `2026-12-21 06:28:59 UTC` (`next-server v15.5.31`, `127.0.0.1:3000`).

### Files Inspected (Key Audit Coverage)
- Auth & Session: `src/lib/auth.ts`, `src/lib/auth-helpers.ts`, `src/middleware.ts`, `src/actions/auth.ts`, `src/app/api/auth/[...all]/route.ts`, `node_modules/better-auth/dist/cookies/index.mjs`
- RBAC & Admin Actions: `src/actions/users.ts`, `src/actions/departments.ts`, `src/actions/courses.ts`, `src/actions/instructors.ts`, `src/actions/exams.ts`, `src/actions/questions.ts`, `src/actions/integrity.ts`, `src/actions/contact.ts`, `src/actions/messages.ts`
- Exam, Attempt & Integrity: `src/actions/attempts.ts`, `src/lib/db/student-exams.ts`, `src/lib/db/exam-integrity-review.ts`, `src/lib/exam-integrity.ts`, `src/lib/db/mappers.ts`, `src/components/exams/ExamIntegrityReviewPanel.tsx`, `src/components/exams/IntegrityCenterClient.tsx`, `src/app/(dashboard)/student/results/[attemptId]/page.tsx`
- Schema & Infra: `src/db/schema/mysql/exams.ts`, `src/db/schema/mysql/attempts.ts`, `next.config.mjs`, `/etc/apache2/sites-enabled/exitexam-prep.conf`, `systemctl status exitexam-prep.service`, `ss -tln`, `curl -sI http://127.0.0.1:3000/login`, `curl -sI http://10.140.18.57/login`, non-secret env flags

### Tests & Checks Executed (Read-Only)
- Live HTTP header probes (`127.0.0.1:3000/login` & `10.140.18.57/login`) — **executed** (confirmed HTTP `200`, missing security headers, exposed `X-Powered-By` & Apache version).
- Read-only MySQL schema/count queries against `exitexam_prep` — **executed** (confirmed 24 tables, 8 migrations, 2 unlimited-attempt exams, 2 terminated attempts blocked by `allow_unlimited_attempts = 1`, 9 unexpired sessions).
- Static sink scan (`dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`, `sql.raw`, `exec`, `spawn`) — **executed** (only static theme script in `src/app/layout.tsx:23`).
- `npm audit --omit=dev --json` — **executed** (`0 critical`, `0 high`, `4 moderate`, `0 low` via `drizzle-kit`/`esbuild`).
- **Not Executed in Phase 1 (by design):** Mutating E2E tests (`scripts/verify-phase*.mjs`) were intentionally **not** re-run during this strictly read-only phase; 19 scripts exist in `scripts/` (note: no dedicated test yet covers 15/30-min role-specific inactivity timeout, non-persistent cookies, or `updateUserRole` session revocation).

### Facts vs. Recommendations Distinction
- All findings marked **Observed Behavior / Evidence** are directly verified from repository source files, read-only MySQL queries, `node_modules/better-auth`, and live `curl`/`ss`/`systemctl` outputs.
- All items under **Recommended Correction** and **Phase 2–5 Implementation Plan** are design proposals awaiting Phase 2–5 execution approval.

---

## 11. Phase 1 Final Review and Handoff

### Findings Confirmed
- **F-01 (HIGH) — Retake Authorization Deadlock & Unauthorized Post-Termination Restart:** **CONFIRMED across all 5 code layers + production DB.**
  - Full lifecycle traced:
    1. Student hits 3rd integrity strike → `recordViolationForAttempt` sets `exam_attempts.status = 'terminated'`, `integrity_status = 'terminated'`, `violation_count = 3`, logs `exam_attempt_terminated` to `admin_activity_logs`.
    2. Student views exams / exam instructions → `fetchAvailableExamsForStudent` (`src/lib/db/student-exams.ts:675`) sets `can_start: !activeAttempt && (isUnlimited || attemptsUsed < effectiveMaxAttempts)`; `ExamInstructionsClient.tsx:60` sets `canStartNew = !activeAttempt && (isUnlimited || attemptsRemaining > 0)`. Neither checks for a `terminated` hold.
    3. Student calls `startExamAttempt` (`src/actions/attempts.ts:212`) → skips limit check whenever `isUnlimited === true` (`allow_unlimited_attempts = 1`). **Confirmed exploitable in production code:** a terminated student on either published production exam (`allow_unlimited_attempts = 1`) can immediately start a new attempt with zero staff authorization!
    4. Admin/Instructor attempts to authorize retake → UI disables **Authorize Retake** (`ExamIntegrityReviewPanel.tsx:203-206`, `IntegrityCenterClient.tsx:323-326`) because `allowUnlimitedAttempts === true`.
    5. Even invoking `authorizeAdditionalExamAttempt` directly (`src/actions/integrity.ts:124-128`) independently rejects with `'This examination already permits unlimited sequential attempts.'`
    6. Database schema (`exam_attempts`, `exam_retake_authorizations`) already supports termination-linked authorizations (`source_attempt_id`, `authorized_by`, `authorized_by_role`, `reason`, `revoked_at`) and does **not** block them.
  - **Mandatory Phase 2 Rule:** **Termination must always override `allow_unlimited_attempts`.** Unlimited attempts must never independently authorize a terminated student to start another attempt. Retake authorization must be explicit, recorded (actor, role, timestamp, reason, `source_attempt_id`), auditable, and enforced server-side.
- **F-02 (HIGH) — Session Policy:** **CONFIRMED in Better Auth `1.7.29` runtime source.**
  - `node_modules/better-auth/dist/cookies/index.mjs:49,97,173` assigns `maxAge: options.session?.expiresIn` (7 days) when `dontRememberMe` is false — producing a **persistent cookie**.
  - `node_modules/better-auth/dist/api/routes/session.mjs:181-182` computes `shouldBeUpdated = session.expiresAt - expiresIn * 1000 + updateAge * 1000 <= Date.now()`. Thus Better Auth's built-in renewal is global (not role-specific) and does not implement per-role 15-min/30-min inactivity timeouts.
  - Confirmed safe architecture for Phase 5: add `session.last_activity_at` (+ optional `absolute_expires_at` hard cap), issue non-persistent session cookies (no `Max-Age`/`Expires`), run centralized role-aware idle enforcement inside `getCurrentSession()` / `getCurrentProfile()` (`15 min` Admin/Instructor, `30 min` Student) with atomic `DELETE` on expiration, throttled conditional `UPDATE` (`>= 60s` delta) to prevent hot-row races across concurrent requests/tabs, and exclude passive background polls from refreshing `last_activity_at`.
- **F-03 (HIGH) — Transport & HTTP Security Separation:**
  - *Application code (safe, no IT dependency):* `next.config.mjs` (`poweredByHeader: false`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, CSP with SHA-256 hash/nonce for `src/app/layout.tsx:23` theme script).
  - *Server/Apache infrastructure (requires `sudo` + TLS cert):* Enable `mod_ssl`, configure TLS termination + HTTP→HTTPS redirect, HSTS, `ServerTokens Prod` / `ServerSignature Off`, switch `BETTER_AUTH_URL` / `NEXT_PUBLIC_APP_URL` to `https://...` so `useSecureCookies` activates automatically.
  - *University IT / network coordination:* DNS hostname + CA-trusted TLS certificate (or campus internal CA installed on lab PCs) and firewall policy ensuring ports `3000` and `3306` remain localhost-only.
- **F-04 (MEDIUM) & F-05 (MEDIUM):** **CONFIRMED.**
  - `updateUserRole` (`src/actions/users.ts:430-518`) does **not** revoke active `session` rows; `updateUserStatus` (`src/actions/users.ts:575-587`) **does** revoke them.
  - Better Auth `rateLimit` (`src/lib/auth.ts:80-89`) does not configure `secondaryStorage` or `customStorage` — confirmed via `node_modules/better-auth/dist/api/rate-limiter/index.mjs:214` that the default `memory` store is **process-local**, resets on restart, and is ineffective across multiple instances. No durable per-account failed-login lockout exists. Password minimum is `6` characters (`src/lib/auth.ts:96`, `src/actions/auth.ts`, `src/actions/users.ts`).
- **F-06 (MEDIUM) — Answer Review Protection:** **CONFIRMED zero leakage.**
  - Every student-facing query/mapper verified clean: `fetchStudentSafeQuestions` (`src/lib/db/student-exams.ts:227-269`), `mapStudentSafeQuestion` (`src/lib/db/mappers.ts:238-259`), `getSafeExamRoomSession` (`src/actions/attempts.ts:759`), `fetchAttemptDetailForStudent` (`src/lib/db/student-exams.ts:754`), and `student/results/[attemptId]/page.tsx`. None serialize `isCorrect`, `correctQuestionId`, or `explanation`.

### Findings Corrected / Clarified During Final Review
- **Clarified F-01 scope:** Added `fetchAvailableExamsForStudent` (`src/lib/db/student-exams.ts:675`) and `ExamInstructionsClient.tsx:60` as additional affected files where `allow_unlimited_attempts` bypassed the termination hold check.
- **Clarified F-05 storage evidence:** Confirmed exact Better Auth `1.7.29` default rate-limit storage location (`node_modules/better-auth/dist/api/rate-limiter/index.mjs:214`).
- **Confirmed F-01–F-13 audit completeness:** Covers authentication, sessions, RBAC, Server Actions, API route (`/api/auth/[...all]`), attempt/result ownership, direct URL guards, role-change revocation, termination/retake enforcement, answer disclosure, and production HTTP/header limitations.

### Findings Remaining Uncertain / Deferred to Runtime Testing
- **Multi-instance scaling behavior:** Currently a single systemd process (`exitexam-prep.service`), so process-local limits are observable in testing; multi-node behavior would require shared MySQL/Redis backing (Phase 5).
- **Live browser visual QA:** Still unverified on `srsadmin1` (no Chrome remote debugging active); to be spot-checked after Phase 4/5 deployment.

### Exact Root Cause of Retake Authorization Problem
Both `allow_unlimited_attempts = 1` exams in `exitexam_prep` trigger:
1. UI disable condition `att.studentStats.allowUnlimitedAttempts` in `ExamIntegrityReviewPanel.tsx` and `IntegrityCenterClient.tsx`.
2. Backend rejection `if (examRow.allowUnlimitedAttempts)` in `src/actions/integrity.ts:124`.
3. Missing termination-hold check in `startExamAttempt` (`src/actions/attempts.ts:212`), `fetchAvailableExamsForStudent` (`src/lib/db/student-exams.ts:675`), and `ExamInstructionsClient.tsx:60`.

### Implementation Dependencies & Phase 2 Files Expected to Change
- **Dependencies:** Phase 2 requires **no database migration** (all needed columns exist on `exam_attempts` and `exam_retake_authorizations`). Phase 3 requires an additive migration on `exams`. Phase 5 requires an additive migration on `session` (`last_activity_at`, optional `absolute_expires_at`).
- **Expected Phase 2 files:**
  - `src/actions/integrity.ts` (`authorizeAdditionalExamAttempt`, optional revocation guard)
  - `src/actions/attempts.ts` (`startExamAttempt`)
  - `src/lib/db/student-exams.ts` (`fetchAvailableExamsForStudent`)
  - `src/lib/db/exam-integrity-review.ts` (expose termination-hold / `requiresRetakeAuthorization` flag)
  - `src/components/exams/ExamIntegrityReviewPanel.tsx` & `src/components/exams/IntegrityCenterClient.tsx`
  - `src/app/(dashboard)/student/exams/[id]/page.tsx` & `ExamInstructionsClient.tsx`
  - `src/types/database.types.ts` (if adding `awaiting_retake_authorization` / `requires_retake_authorization` display metadata)
  - Automated regression tests (`scripts/verify-phase11-policy-and-auth.mjs` / `scripts/verify-phase12-complete.mjs` or targeted Phase 2 verification script)
- **Security Constraints Phase 2 MUST Preserve:**
  - Original `terminated` attempts and `exam_violation_events` rows remain immutable and permanently preserved.
  - Admin has cross-department authorization scope; Instructor is strictly restricted to assigned departments via `verifyDepartmentAuthorization`.
  - Students can **never** authorize or revoke retakes.
  - Active `in_progress` attempts still block concurrent retake grants and duplicate starts (`FOR UPDATE` + `uq_attempt_one_active`).
  - Authorization grants always record actor ID/name/email/role, timestamp, `source_attempt_id`, and mandatory reason, and write to `admin_activity_logs`.
  - Revoking an authorization preserves the grant record alongside revocation metadata.

### Final Implementation Order (Handoff)
1. **Phase 2 — Termination and Retake Authorization** *(F-01)*
2. **Phase 3 — Configurable Student Result Review** *(F-06)*
3. **Phase 4 — Exam Room Typography** *(Times New Roman parity across Exam Room & review views)*
4. **Phase 5 — Session Security, Application Hardening, and Consolidated Verification** *(F-02, F-03, F-04, F-05, F-07, F-08, F-11, F-13 + full regression suite)*

*Final Review Confirmation: No application code, database schema, production data, environment variables, authentication config, or running services were modified during this review. Only `docs/PHASE_1_SECURITY_AUDIT_REPORT.md` was updated.*

