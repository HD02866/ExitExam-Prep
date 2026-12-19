# Phase 18 — Final System Acceptance, Test-Data Hygiene & LAN Deployment Readiness Report

**Project:** ExitExam Prep — University Computer Science Exit Examination Preparation Platform  
**Workspace:** `C:\Users\mmm\Desktop\ExitExam Prep`  
**Stack:** Next.js `14.2.35` (TypeScript), MySQL `8.4.13`, Drizzle ORM, Better Auth  
**Audit Date:** 2026-12-19  
**Git HEAD Baseline:** `84005b8` (working tree contains Phase B4–18 uncommitted work; no commits, pushes, or deployments performed)  
**Final Decision:** **CONDITIONALLY ACCEPTED — BLOCKERS REMAIN**

---

## 1. Executive Summary & Decision Status

Phase 18 resolved all identified verification-script cleanup defects, validated full regression and security gates, completed interactive automated browser QA across Day/Night modes and mobile/tablet/desktop viewports, benchmarked isolated capacity up to 100 concurrent simulated students, and verified Windows/IIS/MySQL/network/backup readiness strictly read-only.

- **Application Code, Test-Data Hygiene & Quality Gates:** **PASSED** (`tsc` `0`, `drizzle-kit check` `0`, `next lint` `0`, `next build` `0`, all active verification suites Phases 3–17 + Phase 8 load test exited `0`).
- **Database Integrity & Preservation:** **PASSED** (`exitexam_prep` untouched at 12 tables / 13 FKs / 0 rows; `exitexam_restore_test` untouched at 12 tables / 0 rows; `exitexam_migration_test` cleanly matches its pre-Phase-18 `209`-row / 22-table / 41-FK state with `0` orphans).
- **Production LAN Deployment Cutover:** **BLOCKED** by unresolved host security, networking, IIS TCP `443` / `MYFORM` disposition, HTTPS origin configuration, live-DB migration (`0001`–`0006`), email-provider omission (optional features disabled safely), and pending human operator physical acceptance.

**Final Decision:** **CONDITIONALLY ACCEPTED — BLOCKERS REMAIN**

---

## 2. Physical Acceptance Verification Matrix (Phases 12, 13, 14, 16, 17)

Automated interactive headless Microsoft Edge CDP verification (`scratch/p18-physical-acceptance.mjs`, 7/7 assertions passed, exit `0`, zero console/runtime JS errors against an ephemeral `127.0.0.1:3116` Next.js production build pointed at `exitexam_migration_test`) exercised real browser DOM, cookies, dialogs, and MySQL persistence. **Human operator physical browser sign-off remains `PENDING`** and is distinguished explicitly below from automated headless browser verification.

| Item | Acceptance Scope | Interactive Headless Browser QA (Edge CDP) | Human Operator Sign-Off | Evidence / Notes |
| --- | --- | --- | --- | --- |
| **Phase 12 — Registration & Recovery Code** | Student signup (`/register`), one-time 16-char code issuance, acknowledgment checkbox gate, landing on `/student`, recovery-code password reset via username + rejection of old password (`[role="alert"]`) + login with new password | **PASSED (Automated)** | **PENDING** | Verified single-use recovery code rotation & session login; human operator sign-off pending |
| **Phase 12 — Admin Temp Password** | Admin temporary password reset, mandatory password change on login | Covered in automated DB/HTTP suite (`verify-phase12-complete.mjs`: 56/56) | **PENDING** | Automated integration coverage; manual browser check not yet executed by operator |
| **Phase 12 — Retakes & Integrity Review** | Attempt-limit enforcement, additional-attempt authorization with reason, immutable attempt history, department-scoped review | Covered in automated DB/HTTP suites (`verify-phase12-complete.mjs`, `verify-phase16-advanced-controls.mjs`) | **PENDING** | Preserved existing physical-test attempt/retake records in `exitexam_migration_test` |
| **Phase 13 — Profiles & Role Management** | Student profile Day/Night persistence across reload (`data-portal-theme="dark"`), replacement recovery code (`[data-testid="replacement-recovery-code"]`), Admin `Provision Account` modal at `768px` tablet width | **PASSED (Automated)** | **PENDING** | Zero clipping at `768px`; role isolation enforced in `verify-phase13-profiles.mjs` (17/17) |
| **Phase 14 & 17 — UI, Responsive & A11y** | `375px` mobile sidebar `Escape`-key close + `0` horizontal overflow, Day/Night consistency, modal focus & semantic disabled states | **PASSED (Automated)** | **PENDING** | Visual screenshots previously captured in Phase 17 artifacts; interactive modals verified in Phase 18 |
| **Phase 16 — Exam Controls & Communication** | Pre-start modal confirmation gate (`disabled` until rules acknowledged), `Flag for Review`, answer option save, `Confirm Final Examination Submission` dialog -> `100%` `PASSED`; Student message compose -> Instructor `Unread (1)` badge -> reply render | **PASSED (Automated)** | **PENDING** | Live SMTP/Resend email delivery (optional email verification & email reset link) remains `BLOCKED (Not Configured)` |

---

## 3. Test-Data Cleanup Defect Repair & Hygiene Proof

### 3.1 Root Cause Diagnosed
Prior runs of `verify-phase10-exam-room.mjs`, `verify-phase12-complete.mjs`, and `verify-phase16-advanced-controls.mjs` created server-triggered `admin_activity_logs` audit entries (`action_type = 'exam_attempt_terminated'`, `admin_id IS NULL`) referencing synthetic `exam_attempt` IDs. Their `finally` cleanup blocks only deleted users/exams/departments without tracking and removing the exact run-created audit log rows, leaving orphaned historical test audit rows after each execution.

### 3.2 Implemented Fixes (Exact Run-Scoped Tracking)
Updated the cleanup routines in all three verification scripts without modifying application source code or pruning historical rows:
- [`scripts/verify-phase10-exam-room.mjs`](file:///C:/Users/mmm/Desktop/ExitExam%20Prep/scripts/verify-phase10-exam-room.mjs): Introduced per-run `runTag` (`crypto.randomUUID().slice(0, 8)`), `createdExamIds`, `createdUserIds`, `createdDeptIds`; before deletion in `finally`, collects exact `exam_attempts.id` and `exam_retake_authorizations.id` for this run's exams/users, queries matching `admin_activity_logs.id` rows where `entity_id` or `admin_id` matches this run's IDs, deletes those exact `admin_activity_logs` IDs, and deletes child-before-parent (`exam_retake_authorizations` -> `exam_attempts` -> `exams` -> `user` -> `departments`).
- [`scripts/verify-phase12-complete.mjs`](file:///C:/Users/mmm/Desktop/ExitExam%20Prep/scripts/verify-phase12-complete.mjs): Added identical run-scoped audit-log ID tracking plus exact `auth_challenges` tracking (`identifier` / `user_id`) prior to FK-ordered entity deletion.
- [`scripts/verify-phase16-advanced-controls.mjs`](file:///C:/Users/mmm/Desktop/ExitExam%20Prep/scripts/verify-phase16-advanced-controls.mjs): Added identical run-scoped `admin_activity_logs` ID tracking across `[...createdConvIds, ...createdExamIds, ...createdUserIds, ...createdDeptIds]` and exact attempt/retake IDs before deleting `conversations` -> `exam_retake_authorizations` -> `exam_attempts` -> `exams` -> `user` -> `departments`.

### 3.3 Repeatability Verification & Historical Residue Disclosure
- **Zero-Residue Proof (`p18-verify-cleanup-hygiene.mjs`):** Executed `verify-phase10-exam-room.mjs`, `verify-phase12-complete.mjs`, and `verify-phase16-advanced-controls.mjs` sequentially for **2 full rounds** against `exitexam_migration_test`:
  - Baseline before Round 1: `209` total rows (`58` `admin_activity_logs` rows).
  - After Round 1: `209` rows (`addedLogsCount: 0`, `removedLogsCount: 0`, `tableDiffs: {}`).
  - After Round 2: `209` rows (`addedLogsCount: 0`, `removedLogsCount: 0`, `tableDiffs: {}`).
- **Pre-Existing Historical Residue Disclosure (Unmodified per Policy):** `exitexam_migration_test` retains **36** pre-existing `admin_id IS NULL` (`Integrity Monitor (...)`) `exam_attempt_terminated` rows generated before Phase 18 repairs, alongside the manual user account `hamdiseid58@gmail.com` (`2026-12-17`), the 5 physical test accounts (`admin@test.local`, `instructor@test.local`, `student1@test.local`, `student2@test.local`, `suspended@test.local`), 4 preserved attempts, and 1 retake authorization (`209` total rows, `0` orphaned foreign keys). No automated historical cleanup was executed.

---

## 4. Database Preservation Audit

| Database | State Verified | Schema & Counts | Notes |
| --- | --- | --- | --- |
| `exitexam_prep` (Live) | **UNTOUCHED** | `12` tables, `13` foreign keys, `0` rows | Verified read-only via `information_schema`; B7–B16 migrations (`0001`–`0006`) NOT applied yet |
| `exitexam_restore_test` | **UNTOUCHED** | `12` tables, `0` rows | B3.3 backup-restore baseline preserved |
| `exitexam_migration_test` | **PRESERVED (`209` rows)** | `22` tables, `41` foreign keys, `0` orphan FKs | Exact match to pre-Phase-18 baseline after cleanup of 8 temporary Phase 18 browser-test `auth_challenges` rows |

---

## 5. Security, Exam-Integrity Architecture & Limitations

### 5.1 Server-Side Authoritative Controls (Verified)
- **Authentication & RBAC:** Better Auth sessions (`session` table) plus authoritative application `profiles` role & `account_status` enforcement (`admin`, `instructor`, `student`, `suspended`). Direct Better Auth public `POST /api/auth/sign-up/email` is disabled unconditionally regardless of environment settings; public registration permits `'student'` only. Password changes revoke other active sessions, and recovery codes are single-use SHA-256/HMAC-hashed with brute-force lockout (`check_recovery_code_attempts` CHECK constraint + lock).
- **Examination Attempt & Answer Security:** `startExamAttempt` validates eligibility, attempt limit, retake authorizations, and active attempts inside a MySQL transaction with row locking and unique active-attempt enforcement. Question correctness keys and explanations are stripped pre-submission. `saveStudentAnswer`, `toggleStudentQuestionFlag`, and `submitExamAttempt` verify session user ownership, active attempt status, non-terminated status, and server-side UTC `expires_at` deadlines.
- **Three-Strike Integrity Enforcement:** Strike 1 and Strike 2 record warnings; Strike 3 atomically marks `status = 'terminated'` and `integrity_status = 'terminated'`, appends `exam_attempt_terminated`, blocks answer saves/flag changes/resumption, counts toward configured attempt caps, and requires authorized Admin/department-scoped Instructor retake intervention for a new attempt ID.
- **Internal Communication:** Department-scoped Instructor/Admin/Student thread authorization, closed-thread reply blocks, and rate limiting.

### 5.2 Honest Browser-Integrity Limitations
Standard web browsers (Chrome, Edge, Firefox) **cannot guarantee OS-level lockdown**. Fullscreen (`requestFullscreen`), `visibilitychange`, `blur`, and navigation unload/beforeunload guards detect and deter casual tab-switching or focus loss, triggering warnings and Strike 3 termination server-side, **but they cannot prevent**:
- Virtual-machine/secondary-device cheating, external phone photography, OS accessibility overlays, dual-monitor extensions, or custom DevTools/automation drivers if unmanaged lab workstations allow them.
- **Institutional Recommendation:** If high-stakes proctored assessments require strict client lockdown, pair ExitExam Prep with **Safe Exam Browser (SEB)** (filtering User-Agent/Config-Key at the reverse proxy or lab policy) or locked-down **Windows Assigned Access / kiosk accounts** inside physically proctored computer labs.

---

## 6. Capacity Benchmark Results (Isolated `exitexam_migration_test`)

Tested against an ephemeral Next.js production server bound to `127.0.0.1` (`exitexam_migration_test`) using [`verify-phase8-load.mjs`](file:///C:/Users/mmm/Desktop/ExitExam%20Prep/scripts/verify-phase8-load.mjs) (`25` students) and `p18-capacity-benchmark.mjs` (`50` and `100` concurrent students). All synthetic users, sessions, exams, and audit logs created by the benchmarks were cleaned immediately afterward (`209` baseline rows maintained).

### 6.1 Measured Throughput & Latency Comparison

| Concurrency Tier | Auth Burst (`15`/IP) | `GET /student/exams` | `startExamAttempt` (MySQL tx) | `GET /take` Exam Room | `saveStudentAnswer` (5× per student) | `submitExamAttempt` (MySQL tx + score) | `GET /student/results` | Total Errors | Peak Node RSS / MySQL Max Conn |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **25 Students** (`verify-phase8-load`) | Sequential setup | Avg `448.4 ms` / P95 `451.9 ms` | Avg `405.4 ms` / P95 `601.9 ms` | — | Avg `285.7 ms` / P95 `482.9 ms` (`125` reqs) | Avg `313.1 ms` / P95 `483.4 ms` | Avg `325.2 ms` / P95 `328.1 ms` | **0** | `155.9 MB` / Default pool `10` |
| **50 Students** (`p18-capacity`) | Avg `493.2 ms` / P95 `638.1 ms` | Avg `745.9 ms` / P95 `766.6 ms` | Avg `621.5 ms` / P95 `875.0 ms` | Avg `530.2 ms` / P95 `535.3 ms` | Avg `572.8 ms` / P95 `1049.7 ms` (`250` reqs) | Avg `541.4 ms` / P95 `866.8 ms` | Avg `592.1 ms` / P95 `595.9 ms` | **0** | `259.7 MB` / `21` of `151` |
| **100 Students** (`p18-capacity`) | Avg `469.6 ms` / P95 `596.6 ms` | Avg `1131.4 ms` / P95 `1192.1 ms` | Avg `1267.8 ms` / P95 `2106.8 ms` | Avg `1009.3 ms` / P95 `1020.5 ms` | Avg `753.6 ms` / P95 `1334.0 ms` (`500` reqs) | Avg `837.6 ms` / P95 `1358.1 ms` | Avg `1074.0 ms` / P95 `1098.9 ms` | **0** | `281.0 MB` / `21` of `151` |

### 6.2 Critical Engineering & Operational Capacity Findings
1. **Hardware Mismatch Warning:** The current test machine runs **Windows 11 Pro (Build 26300), Intel Core i7-10700 (8C/16T @ 2.90 GHz), 7.83 GB RAM (0.89 GB free during load testing), NVMe/SSD (`930.51 GB`)**, whereas the documented target LAN server spec is **Windows 10 Pro, Intel Core i5-8400 (6C), 4 GB RAM, 1 TB HDD**. While 50 and 100 concurrent simulated requests succeeded with zero errors on the 8-core / 7.83 GB host, `4 GB RAM` + mechanical `1 TB HDD` disk I/O + MySQL buffer pool contention on the target host may experience higher latency/swapping under 100 simultaneous exam starts without hardware RAM upgrade (`8 GB+` recommended) or staggered cohort start windows.
2. **MySQL Pool Queueing (`MYSQL_POOL_MAX=10`):** Under `100` simultaneous `startExamAttempt` transactions, `p95` rose from `601.9 ms` (`25` users) -> `875.0 ms` (`50`) -> `2106.8 ms` (`100`) because `src/db/mysql.ts` defaults `MYSQL_POOL_MAX` to `10`. Setting `MYSQL_POOL_MAX=20`–`25` (within MySQL `max_connections=151`) can reduce queuing delay if target RAM allows.
3. **Shared Classroom NAT Login Rate Limit (`20 req / 10s` per IP):** `src/lib/auth.ts` configures Better Auth `rateLimit.customRules['/sign-in/*'] = { window: 10, max: 20 }`. If 50–100 students inside a single NAT'd lab subnet sign in within the same 10-second burst and the reverse proxy either masks client IPs or `AUTH_TRUST_PROXY=false` ignores `X-Forwarded-For`, requests past the 20th will receive HTTP `429`. **Mitigation:** Ensure each workstation has a distinct campus LAN IP forwarded by the trusted TLS proxy (`AUTH_TRUST_PROXY=true`) OR stagger lab logins across 15–30 seconds / tune the rule prior to large single-NAT exams.

---

## 7. Final Quality Gates & Automated Regression Summary

All quality gates and verification suites ran after every Phase 18 script edit and production build against `exitexam_migration_test`:

| Verification Check | Result | Exit Code | Notes |
| --- | --- | --- | --- |
| `npx.cmd tsc --noEmit --incremental false` | **PASSED** (`0` errors) | `0` | Clean strict TypeScript pass |
| `npx.cmd drizzle-kit check --config=drizzle.config.mysql.ts` | **PASSED** (`Everything's fine`) | `0` | Schema snapshots `0000`–`0006` valid |
| `npm.cmd run lint` (`next lint`) | **PASSED** (`0` warnings/errors) | `0` | Ran cleanly outside sandbox (`BypassSandbox: true`; sandboxed run hung on internal Next check) |
| `npm.cmd run build` (`next build`) | **PASSED** (`32/32` static/app routes compiled) | `0` | Production build verified in `.next` |
| `scripts/verify-mysql-introspection.mjs` | **PASSED** | `0` | MySQL `8.4.13`, `22` tables, `41` FKs (`exitexam_migration_test`) |
| `scripts/verify-phase3-examination.mjs` | **PASSED (`73/73`)** | `0` | — |
| `scripts/verify-phase4-better-auth.mjs` | **PASSED (`30/30`)** | `0` | — |
| `scripts/verify-phase5-users.mjs` | **PASSED (`31/31`)** | `0` | Includes transaction rollback check |
| `scripts/verify-phase5-academic.mjs` | **PASSED (`26/26`)** | `0` | — |
| `scripts/verify-phase6-examinations.mjs` | **PASSED (`23/23`)** | `0` | Includes failed question/option rollback check |
| `scripts/verify-phase7-student-examinations.mjs` | **PASSED (`19/19`)** | `0` | Includes atomic concurrent start convergence |
| `scripts/verify-phase8-integration.mjs` | **PASSED (`8/8`)** | `0` | End-to-end RBAC & cross-student protection |
| `scripts/verify-phase8-load.mjs` | **PASSED (`25` students, `0` errors)** | `0` | Baseline concurrency test |
| `scripts/verify-phase9-hardening.mjs` | **PASSED (`8/8`)** | `0` | — |
| `scripts/verify-phase10-exam-room.mjs` | **PASSED (`10/10`)** | `0` | Verified zero synthetic residue across runs |
| `scripts/verify-phase11-policy-and-auth.mjs` | **PASSED (`28/28`)** | `0` | Three-strike concurrency + OTP lock |
| `scripts/verify-phase12-complete.mjs` | **PASSED (`56/56`)** | `0` | Retake limits + recovery code brute-force lock |
| `scripts/verify-phase13-profiles.mjs` | **PASSED (`17/17`)** | `0` | — |
| `scripts/verify-phase14-ui.mjs` | **PASSED (`7/7`)** | `0` | — |
| `scripts/verify-phase16-advanced-controls.mjs` | **PASSED (`23/23`)** | `0` | Verified zero synthetic residue across runs |
| `scripts/verify-phase17-ui.mjs` | **PASSED (`8/8`)** | `0` | — |

*(Note: Legacy Supabase-era scripts `verify-phase2-governance.mjs` and `verify-phase2-security-audit.mjs` inspect archived Supabase migration artifacts and were excluded from active MySQL regression counts.)*

---

## 8. Windows Server, IIS, Network, HTTPS & Backup Readiness (Read-Only)

### 8.1 Preflight Security Script (`scripts/ops/preflight-security.ps1`)
Executed read-only (`exit code 2`): **`PASS=4 | WARN=2 | FAIL=7`**:
- **PASS (4):** `Ethernet` interface present (`Public`); TCP `443` listener present (`System` / `PID 4`); all `9` operational scripts under `scripts/ops/`, `scripts/sync-live-exitexam-prep.sql`, `.env.local`, and `.next/BUILD_ID` exist; `docs/OPERATIONS_WINDOWS_LAN.md` documented.
- **WARN (2):** TCP `3000` is currently not listening (dev/test server stopped cleanly); Scheduled Task `ExitExamPrepServer` is not yet registered.
- **FAIL (7 Pre-Cutover Security Blockers):**
  1. MySQL TCP `3306` listening on wildcard `::` instead of `127.0.0.1`.
  2. MySQL X-Protocol TCP `33060` listening on wildcard `::` instead of `127.0.0.1`.
  3. Missing `bind-address = 127.0.0.1` in `my.ini`.
  4. Missing `mysqlx-bind-address = 127.0.0.1` in `my.ini`.
  5. `4` active Windows Firewall inbound `mysqld` allow rules (`Public`, `Port=Any`).
  6. `2` broad inbound `Node.js JavaScript Runtime` firewall rules.
  7. Both `World Wide Web Services (HTTPS Traffic-In)` and `World Wide Web Services (QUIC Traffic-In)` allow `RemoteIP=Any`.

### 8.2 IIS `W3SVC` / `/MYFORM/MYFORM/` / Port 443 Findings
- Registry `HKLM\SOFTWARE\Microsoft\InetStp` confirms **IIS 10.0** (`W3SVC`, `WAS`, `FastCGI`, `ManagementConsole`, `FTPSvc`) is installed, and `System (PID 4)` holds TCP `443`.
- Inspecting full IIS sites, physical directories, `MYFORM` application usage logs, and `netsh http show sslcert` bindings requires **Administrator elevation** and campus IT confirmation. Until an administrator confirms whether `/MYFORM/MYFORM/` can be retired/moved (freeing `443` for Caddy) or must coexist behind IIS ARR + URL Rewrite (`http://127.0.0.1:3000`), TCP `443` routing remains an explicit blocker.

### 8.3 Dynamic DHCP & Trusted HTTPS URLs
- Current `ipconfig` confirms the server's `Ethernet` IPv4 address dynamically changed again via DHCP to **`10.140.8.39`** (`/24`, gateway `10.140.8.1`) — previously `10.140.8.22` and `10.140.8.26`.
- A production LAN cutover requires a **static IP or MAC-bound DHCP reservation**, an internal DNS name (e.g., `exitexam.university.edu`), a **university-trusted TLS certificate on TCP `443`**, and `.env.local` updates (`BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `AUTH_TRUST_PROXY=true`).
- **Scheduled Task Identity:** Register `ExitExamPrepServer` under a dedicated **least-privilege Windows service account** (`ExitExamService`), **not** `NT AUTHORITY\SYSTEM`.

### 8.4 Backup & Restore Readiness
Verified backup files outside workspace in `C:\Users\mmm\Desktop\ExitExam Prep Backups`:
- `exitexam_prep_backup_2026-12-03_105834.sql` (`16,862` bytes, `2026-12-03 10:58:47`; previously SHA-256 verified and **restore-tested successfully** into `exitexam_restore_test` in Phase B3.3).
- `exitexam_prep_backup_2026-12-11_154035.sql` (`17,020` bytes, `2026-12-11 15:42:00`).

---

## 9. Exact Pre-Cutover Blockers (Must Clear Before Live Production Launch)

1. **Human Operator Physical Acceptance:** Complete operator sign-off across registration/recovery-code reset, Admin temp-password forced change, retake authorization/revocation, instructor department scoping, Day/Night + 375/768/1280px UI, and exam messaging.
2. **MySQL Listener & Firewall Hardening (Elevated):** Set `bind-address = 127.0.0.1` and `mysqlx-bind-address = 127.0.0.1` in `my.ini`, restart `MySQL84`, and disable all 4 `mysqld` + 2 `Node.js` broad firewall allow rules via [`scripts/ops/configure-windows-lan.ps1`](file:///C:/Users/mmm/Desktop/ExitExam%20Prep/scripts/ops/configure-windows-lan.ps1).
3. **IIS / `MYFORM` Disposition & TCP `443` Reverse Proxy (Elevated + University IT):** Inspect IIS site bindings and `/MYFORM/MYFORM/` logs as Administrator, select IIS ARR+Rewrite vs Caddy reverse proxy (`http://127.0.0.1:3000`), install campus-trusted TLS certificate, and scope `443`/QUIC inbound firewall rules strictly to the approved campus LAN CIDR subnet.
4. **Network Stability & Production `.env.local`:** Assign static/DHCP-reserved server IP (currently drifting at `10.140.8.39`), assign HTTPS domain, switch `MYSQL_DATABASE_URL` to `exitexam_prep`, set `BETTER_AUTH_URL` / `NEXT_PUBLIC_APP_URL` / `BETTER_AUTH_TRUSTED_ORIGINS` to HTTPS origin, set `AUTH_TRUST_PROXY=true`, configure `MYSQL_POOL_MAX=20` (if RAM permits), and optionally configure campus SMTP/Resend TLS if email links/verification are desired.
5. **Live Database Backup & Schema Cutover:** Take a fresh pre-cutover backup of `exitexam_prep`, apply migrations `0001`–`0006` safely in sequence (bringing `exitexam_prep` from 12 tables / 13 FKs to 22 tables / 41 FKs), provision the real initial Admin account (without running dev seed fixtures on live data), and run `preflight-security.ps1` until `FAIL=0`.
6. **Hardware Validation on Target 4 GB / HDD Machine:** Re-verify login bursts (`20/10s` per-IP NAT behavior), RAM ceiling (`MYSQL_POOL_MAX`, `NODE_OPTIONS` heap), and disk contention on the target Windows 10 `4 GB` HDD server if more than `25`–`50` simultaneous exam starts will occur in one lab batch.

---

## 10. Ordered University LAN Cutover Runbook (Future Authorized Execution)

1. Take fresh backup of `exitexam_prep` outside project directory (`scripts/ops/backup-mysql.ps1`).
2. Complete elevated IIS/`MYFORM` audit -> configure TCP `443` HTTPS proxy -> apply static IP / DHCP reservation & approved LAN CIDR firewall scope (`scripts/ops/configure-windows-lan.ps1`).
3. Harden MySQL (`127.0.0.1` binding only) and verify TCP `3306`/`33060` do not listen externally.
4. Update `.env.local` for production (`exitexam_prep`, HTTPS URLs, `AUTH_TRUST_PROXY=true`, fresh production `BETTER_AUTH_SECRET`, optional verified SMTP TLS).
5. Apply reviewed Drizzle migrations `0001`–`0006` against `exitexam_prep` and verify `22` tables / `41` FKs (`scripts/verify-mysql-introspection.mjs` read-only).
6. Run `npm.cmd run build`, start server on `127.0.0.1:3000` (`scripts/ops/start-production.ps1`), and register `ExitExamPrepServer` under least-privilege `ExitExamService`.
7. Verify `preflight-security.ps1` (`FAIL=0`), probe HTTPS `/` and `/login`, verify Admin login & smoke checks from a campus client, then freeze configuration.
