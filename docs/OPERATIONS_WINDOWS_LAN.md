# ExitExam Prep — Windows 10 Pro & University LAN Operations Guide

This runbook documents pre-cutover security hardening, production operation, HTTPS TLS termination, MySQL network isolation, backup, recovery, and maintenance for **ExitExam Prep** on the target Windows 10 Pro server (`i5-8400`, `4 GB RAM`, `1 TB HDD`, `MySQL 8.4.13`).

---

## 1. Server Prerequisites

- **OS:** Windows 10 Pro (64-bit)
- **Hardware:** Intel Core i5-8400 (6 cores), 4 GB RAM, 1 TB HDD
- **Runtime:** Node.js LTS (`>= 20.x`) and npm
- **Database:** MySQL Server 8.4 (`MySQL84` Windows service, Automatic startup, port `3306`)
- **Application Root:** `C:\Users\mmm\Desktop\ExitExam Prep` *(or dedicated non-Desktop directory if relocated during final hardening)*
- **External Backup Root:** `C:\Users\mmm\Desktop\ExitExam Prep Backups`

> [!IMPORTANT]
> Never run `npm run dev` in production. Use only the compiled Next.js production build (`npm.cmd run build` + `scripts\ops\start-production.ps1`).

---

## 2. Production Environment Configuration (`.env.local`)

Store secrets only in `C:\Users\mmm\Desktop\ExitExam Prep\.env.local` (gitignored, never commit or print). Required variables (see [.env.example](file:///c:/Users/mmm/Desktop/ExitExam%20Prep/.env.example)):

- `MYSQL_DATABASE_URL`: Least-privileged MySQL connection URI pointing to `127.0.0.1:3306/exitexam_prep` using `exitexam_app@localhost`.
- `MYSQL_POOL_MAX`: `10` (sized conservatively for 4 GB RAM).
- `MYSQL_SSL`: `false` (loopback MySQL connection only).
- `BETTER_AUTH_SECRET`: 64-character random secret key.
- `BETTER_AUTH_URL`: Exact IT-approved HTTPS production origin (e.g., `https://exitexam.university.edu`).
- `NEXT_PUBLIC_APP_URL`: Exact match to `BETTER_AUTH_URL` (rebuild with `npm.cmd run build` after updating public URL values).
- `BETTER_AUTH_TRUSTED_ORIGINS`: Explicit comma-separated origin allowlist containing ONLY the IT-approved HTTPS origin and local loopback origins (`https://exitexam.university.edu,http://localhost:3000,http://127.0.0.1:3000`). **Never** enable automatic wildcard discovery of all host NICs in final production.

---

## 3. MySQL Network Isolation (`my.ini`)

MySQL **must** listen exclusively on `127.0.0.1` so student or campus devices can never reach port `3306` or `33060` across the LAN.

1. **Back up `my.ini` before editing (Administrator PowerShell):**
   ```powershell
   $Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
   Copy-Item "C:\ProgramData\MySQL\MySQL Server 8.4\my.ini" "C:\Users\mmm\Desktop\ExitExam Prep Backups\my.ini.$Stamp.bak"
   ```
2. **Add loopback binding under `[mysqld]` in `C:\ProgramData\MySQL\MySQL Server 8.4\my.ini`:**
   ```ini
   [mysqld]
   bind-address = 127.0.0.1
   mysqlx-bind-address = 127.0.0.1
   ```
   *(Alternatively, set `mysqlx=0` if MySQL X Protocol on port `33060` is confirmed unused.)*
3. **Restart `MySQL84` during an approved maintenance window:**
   ```powershell
   Restart-Service -Name MySQL84
   ```
4. **Verify listeners and isolation:**
   ```powershell
   # Must list ONLY 127.0.0.1 (never :: or 0.0.0.0) on both 3306 and 33060 (or 33060 absent if disabled)
   Get-NetTCPConnection -LocalPort 3306,33060 -State Listen -ErrorAction SilentlyContinue |
     Select-Object LocalAddress, LocalPort, OwningProcess

   # Confirm local exitexam_app connection still succeeds (prompts safely without CLI password)
   & "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe" -h 127.0.0.1 -P 3306 -u exitexam_app -p -e "SELECT 1;"
   ```
5. **Verify remote refusal:** From another computer on the LAN, run `Test-NetConnection -ComputerName <SERVER-IP> -Port 3306` and `Port 33060` — both must report **`TcpTestSucceeded : False`**.

---

## 4. Firewall Security Architecture

**Required Target State:**
- **MySQL TCP `3306`:** Local loopback (`127.0.0.1`) only; zero inbound firewall allow rules.
- **MySQL X Protocol TCP `33060`:** Local loopback (`127.0.0.1`) only or disabled; zero inbound firewall allow rules.
- **Next.js TCP `3000`:** Loopback (`127.0.0.1:3000`) only behind the local HTTPS reverse proxy; zero external access once HTTPS is active.
- **HTTPS TCP `443`:** Inbound allowed **only from the university-IT-approved remote subnet** (`-RemoteAddress <CIDR>`).
- **Wildcard Rules Removed:** All broad `Node.js JavaScript Runtime` (`LocalPort: Any`) rules and all `mysqld` / `Laragon` / `3306` / `33060` allow rules must be disabled.
- **Network Profile Preserved:** Never automatically switch Windows `Ethernet` from `Public` to `Private`; keep the existing profile intact and rely on explicit `-RemoteAddress` subnet filtering.

### Running `configure-windows-lan.ps1` (Elevated Administrator Only)

The script prompts for interactive confirmation (`APPLY`) and refuses wildcard (`Any` / `*` / `0.0.0.0/0`) or missing parameters:

```powershell
cd "C:\Users\mmm\Desktop\ExitExam Prep"

# Production HTTPS configuration (requires IT-approved CIDR, e.g. replacement placeholder <APPROVED-LAB-CIDR>)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\configure-windows-lan.ps1 `
  -ApprovedRemoteSubnet "<APPROVED-LAB-CIDR>" `
  -Port 443

# Controlled temporary pre-TLS HTTP testing ONLY (never for live student auth/exams)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\configure-windows-lan.ps1 `
  -ApprovedRemoteSubnet "<APPROVED-LAB-CIDR>" `
  -Port 3000 `
  -ConfirmTemporaryHttpTesting
```

### Read-Only Security Preflight

Run at any time without modifying the system or database:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\preflight-security.ps1
```

*(Run from an elevated Administrator PowerShell prompt when full SCM, Task Scheduler, and `my.ini` inspection visibility is required.)*

---

### 5. HTTPS Production Readiness Architecture

> [!WARNING]
> **Plain HTTP is NOT acceptable for real student authentication, administrator logins, or live examination sessions.** Passwords and Better Auth session cookies traverse plain HTTP unencrypted.

**Required Production Request Path:**

`Student Browser → HTTPS TCP 443 (Trusted TLS Termination) → Localhost HTTP TCP 3000 (Next.js) → Localhost TCP 3306 (MySQL 8.4)`

Before opening live university access, complete all of the following prerequisites:
1. **Approved Server Address / Hostname:** Obtain a university-IT-approved static IPv4/DHCP reservation and optional internal DNS hostname (e.g., `exitexam.<department>.edu`).
2. **Trusted Certificate:** Obtain a TLS certificate issued by the university internal CA (or another CA trusted by client devices) matching that approved hostname/IP, and ensure the CA root/intermediate certificate is trusted by student lab machines and administrator browsers.
3. **Lightweight Local TLS Proxy:** Terminate TLS on **TCP `443`** on the same Windows host (for example, IIS + ARR/URL Rewrite or a lightweight reverse proxy binary such as Caddy) forwarding to `http://127.0.0.1:3000` with `Host` and `X-Forwarded-Proto: https` preserved.
4. **Better Auth HTTPS Environment Settings (`.env.local`):**
   - Set `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` to the exact `https://...` production URL (`src/lib/auth.ts` enables `Secure` cookies automatically whenever `BETTER_AUTH_URL` starts with `https://`).
   - Set `BETTER_AUTH_TRUSTED_ORIGINS` explicitly to `"https://<approved-host>,http://localhost:3000,http://127.0.0.1:3000"`.
   - Rebuild (`npm.cmd run build`) and start Next.js bound to loopback only (`-BindHost 127.0.0.1 -Port 3000`).
5. **Close External Port `3000`:** Re-run `configure-windows-lan.ps1 -Port 443 -ApprovedRemoteSubnet "<APPROVED-LAB-CIDR>"` so any temporary TCP `3000` firewall rule is automatically removed.

---

## 6. DHCP Reservation & Network Stability

- **Observed Dynamic Lease Issue:** The server's `Ethernet` adapter uses DHCP and changed IPv4 address during B9 validation (most recently observed at `10.140.8.26/24`; earlier `10.140.8.22/24`). Neither dynamic address is guaranteed to survive reboots or lease renewals.
- **University IT Requirement:** Before live cutover, request that university IT:
  1. Create a permanent **DHCP reservation** (or assign an approved static IPv4 outside the DHCP pool) for this server's wired `Ethernet` adapter.
  2. Provide the approved student/lab source CIDR subnet(s) for firewall `-RemoteAddress` scoping.
  3. Optionally register an internal DNS record pointing to the reserved server IP.
- **Post-IT Configuration:** Once IT confirms the permanent hostname/IP, update `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL`, and `BETTER_AUTH_TRUSTED_ORIGINS` explicitly in `.env.local`, run `npm.cmd run build`, and start the server without `-AllowDetectedLanOrigin`.

---

## 7. Application Startup, Shutdown & Windows Startup Task Account

### Startup, Status & Shutdown Commands

```powershell
cd "C:\Users\mmm\Desktop\ExitExam Prep"

# Build once after source/NEXT_PUBLIC_* changes
npm.cmd run build

# Production behind local HTTPS reverse proxy (loopback 127.0.0.1:3000, explicit origins)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\start-production.ps1 -BindHost 127.0.0.1 -Port 3000

# Status & health probe
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\status-production.ps1

# Clean shutdown
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\stop-production.ps1
```

### Windows Scheduled Task Account Assessment (`NT AUTHORITY\SYSTEM` vs Least Privilege)

- **ACL Verification Result:** `icacls` confirmed `NT AUTHORITY\SYSTEM` currently has Full Control (`(F)`) on `C:\Users\mmm\Desktop\ExitExam Prep`, `.env.local`, `logs\`, and `C:\Program Files\nodejs\node.exe`, and `powershell.exe` executes cleanly. Therefore `SYSTEM` *can* technically start the process, read `.env.local`, write `logs/` + `production.pid`, and connect to `127.0.0.1:3306`.
- **Security Assessment (`SYSTEM` Not Recommended for Production):** Running an internet/LAN-facing Node.js web application under `NT AUTHORITY\SYSTEM` violates least privilege because any Node.js RCE or file-write vulnerability would grant full local SYSTEM compromise.
- **Recommended Least-Privilege Configuration:** Create a dedicated non-administrator local service account (e.g., `ExitExamService`) with:
  1. Interactive logon and Remote Desktop (`SeInteractiveLogonRight`, `SeRemoteInteractiveLogonRight`) denied; `"Log on as a batch job"` (`SeBatchLogonRight`) granted.
  2. Relocate (or ACL-grant) the production folder outside interactive user Desktop profiles (e.g., `C:\Apps\ExitExamPrep`) with:
     - `Read & Execute (RX)` on the application directory and `node.exe`.
     - `Read (R)` only on `.env.local` (restricted to Administrators + `ExitExamService`).
     - `Modify (M)` only on `logs\`.
  3. Pass `-TaskAccount "ExitExamService"` to `scripts\ops\configure-windows-lan.ps1` (which sets `RunLevel Limited`, `MultipleInstances IgnoreNew`, `RestartCount 3`, and tracks child `node.exe` PID cleanly in `-Foreground` mode).

---

## 8. Backup & Restore Procedures

### Backup (Outside Workspace)

```powershell
cd "C:\Users\mmm\Desktop\ExitExam Prep"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\backup-mysql.ps1
```

Saves timestamped `.sql` dumps to `C:\Users\mmm\Desktop\ExitExam Prep Backups\` and outputs size and SHA-256 checksum without displaying credentials.

### Restore (Verified Rollback)

```powershell
# 1. Stop Next.js application before restoring live DB
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\mmm\Desktop\ExitExam Prep\scripts\ops\stop-production.ps1"

# 2. Verify SHA-256 matches recorded checksum
Get-FileHash -Path "C:\Users\mmm\Desktop\ExitExam Prep Backups\<backup-file>.sql" -Algorithm SHA256

# 3. Restore via mysql.exe (interactive password prompt)
Get-Content "C:\Users\mmm\Desktop\ExitExam Prep Backups\<backup-file>.sql" -Raw |
  & "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe" -h 127.0.0.1 -u exitexam_app -p exitexam_prep

# 4. Restart production server
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\mmm\Desktop\ExitExam Prep\scripts\ops\start-production.ps1" -BindHost 127.0.0.1 -Port 3000
```

---

## 9. Logs, Safe Updates & Power-Failure Recovery

- **Application Logs:** `logs\production.out.log`, `logs\production.err.log`, and `logs\production.pid` (auto-rotated above `10 MB`).
- **MySQL Logs:** `C:\ProgramData\MySQL\MySQL Server 8.4\Data\*.err`.
- **Safe Update Flow:** Backup DB (`backup-mysql.ps1`) → stop Next.js (`stop-production.ps1`) → apply approved migrations → run `tsc` & `npm.cmd run build` → start Next.js (`start-production.ps1`) → run `preflight-security.ps1` & `status-production.ps1`.
- **Power-Failure Recovery:** Windows boots `MySQL84` (`Automatic`) → `ExitExamPrepServer` task runs `start-production.ps1 -BindHost 127.0.0.1 -Port 3000 -Foreground` after `15s` delay, waits up to `30s` for MySQL `127.0.0.1:3306`, prevents duplicate Node listeners, and restores in-progress exam attempts using server-persisted UTC deadlines.

---

## 10. Production Email Delivery (SMTP TLS / Resend), Validation & Proxy Header Trust

- **Public Registration & Independent Recovery Policy:** Direct Better Auth `/api/auth/sign-up/email` is disabled unconditionally regardless of environment variables. Student registration (`/register`) works without requiring SMTP or an email API, creates strictly `'student'` accounts with `email_verified = false`, and issues a one-time hashed personal recovery code. Optional email verification (`/student/profile`) and email password-reset links (`/reset-password` → Email Link tab) become active once an email provider is configured; otherwise automated emails fail closed without impacting student registration or recovery-code resets.
- **Required Configuration Location:** Configure email settings in `C:\Users\mmm\Desktop\ExitExam Prep\.env.local` (never commit secrets), then run `npm run email:verify` and restart the server (`start-production.ps1`) so the running Next.js process picks up updated values.

### Option A: Resend Transactional Email API (Recommended when outbound HTTPS is permitted)
```env
EMAIL_PROVIDER=resend
EMAIL_FROM="ExitExam Prep <noreply@your-verified-domain.edu>"
RESEND_API_KEY="re_xxxxxxxxxxxxxxxxxxxxxxxxx"
```

### Option B: University SMTP Relay with Mandatory TLS
```env
EMAIL_PROVIDER=smtp
EMAIL_FROM="ExitExam Prep <noreply@exitexam.university.edu>"
SMTP_HOST="smtp.university.edu"
SMTP_PORT=587
SMTP_SECURE=false
SMTP_REQUIRE_TLS=true
# SMTP_CA_CERT_FILE="C:\certs\university-ca.pem"   # Optional private campus CA bundle
SMTP_USER="exitexam-mailer@university.edu"
SMTP_PASS="<smtp-app-password>"
```
*(Or use port `465` with `SMTP_SECURE=true` for implicit TLS. Plaintext remote or authenticated SMTP is automatically rejected.)*

### Provider Validation & Safe Inbox Delivery Test Procedure

1. **Validate provider configuration & TLS/API handshake (sends zero emails, prints zero secrets):**
   ```powershell
   npm run email:verify
   ```
2. **Send a single controlled test email to an operator-owned inbox:**
   ```powershell
   npm run email:verify -- --send-to operator-inbox@example.com
   ```
3. **Complete physical UI verification (when email delivery is enabled):**
   - Open `/student/profile` for an unverified student, request a 6-digit email verification code, and verify confirmation updates `Email Verified` status.
   - Open `/reset-password` → **Email Link**, request a reset link for a verified account, open the received link/token, choose a new password, and confirm old sessions are revoked.

- **Proxy IP Trust (`AUTH_TRUST_PROXY`):** Keep `AUTH_TRUST_PROXY=false` unless Next.js listens strictly on `127.0.0.1` behind a trusted HTTPS reverse proxy (IIS/Caddy) that sets `X-Real-IP` / `X-Forwarded-For`. Client-supplied forwarding headers are ignored when `AUTH_TRUST_PROXY` is disabled.
