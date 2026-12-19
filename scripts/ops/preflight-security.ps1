<#
.SYNOPSIS
  Read-only Windows & network security preflight verification for ExitExam Prep.
.DESCRIPTION
  Performs zero changes (no firewall edits, no service restarts, no DB writes, no secret output).
  Reports clear [PASS], [WARN], and [FAIL] checks for pre-cutover readiness.
  For complete firewall/service/ACL visibility on locked-down hosts, run in an elevated
  Administrator PowerShell prompt:
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\preflight-security.ps1
#>
[CmdletBinding()]
param(
  [int]$AppPort = 3000,
  [int]$HttpsPort = 443,
  [string]$InterfaceAlias = 'Ethernet',
  [string]$TaskName = 'ExitExamPrepServer'
)

$ErrorActionPreference = 'Continue'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path

$PassCount = 0
$WarnCount = 0
$FailCount = 0

function Report-Check {
  param(
    [ValidateSet('PASS', 'WARN', 'FAIL')]
    [string]$Status,
    [string]$Check,
    [string]$Detail
  )
  switch ($Status) {
    'PASS' { $script:PassCount++ }
    'WARN' { $script:WarnCount++ }
    'FAIL' { $script:FailCount++ }
  }
  Write-Output ("  [{0}] {1} -- {2}" -f $Status.PadRight(4), $Check, $Detail)
}

function Parse-NetshInboundRules {
  $RawLines = & netsh advfirewall firewall show rule name=all dir=in 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $RawLines) {
    return @()
  }

  $Rules = New-Object System.Collections.Generic.List[object]
  $Current = $null
  foreach ($Line in $RawLines) {
    if ($Line -match '^\s*Rule Name:\s*(.+)$') {
      if ($Current) { $Rules.Add([PSCustomObject]$Current) }
      $Current = @{
        RuleName   = $Matches[1].Trim()
        Enabled    = ''
        Profiles   = ''
        LocalIP    = ''
        RemoteIP   = ''
        Protocol   = ''
        LocalPort  = ''
        Action     = ''
      }
      continue
    }
    if (-not $Current) { continue }
    if ($Line -match '^\s*Enabled:\s*(.+)$')   { $Current.Enabled   = $Matches[1].Trim() }
    elseif ($Line -match '^\s*Profiles:\s*(.+)$')  { $Current.Profiles  = $Matches[1].Trim() }
    elseif ($Line -match '^\s*LocalIP:\s*(.+)$')   { $Current.LocalIP   = $Matches[1].Trim() }
    elseif ($Line -match '^\s*RemoteIP:\s*(.+)$')  { $Current.RemoteIP  = $Matches[1].Trim() }
    elseif ($Line -match '^\s*Protocol:\s*(.+)$')  { $Current.Protocol  = $Matches[1].Trim() }
    elseif ($Line -match '^\s*LocalPort:\s*(.+)$') { $Current.LocalPort = $Matches[1].Trim() }
    elseif ($Line -match '^\s*Action:\s*(.+)$')    { $Current.Action    = $Matches[1].Trim() }
  }
  if ($Current) { $Rules.Add([PSCustomObject]$Current) }
  return $Rules
}

$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

Write-Output '===================================================================='
Write-Output '  ExitExam Prep -- Read-Only Pre-Cutover Security Preflight'
Write-Output '===================================================================='
Write-Output ("Elevation Context : {0}" -f $(if ($IsAdmin) { 'Administrator (Full Visibility)' } else { 'Standard User (Run in Administrator PowerShell for full SCM/Task/my.ini visibility)' }))

# 1. Windows Network Profile
$ConnProfile = Get-NetConnectionProfile -InterfaceAlias $InterfaceAlias -ErrorAction SilentlyContinue
if ($ConnProfile) {
  $Cat = [string]$ConnProfile.NetworkCategory
  $Status = if ($Cat -eq 'Public') { 'PASS' } else { 'WARN' }
  Report-Check -Status $Status -Check 'Windows Network Profile' -Detail "$InterfaceAlias is '$Cat' (profile should remain preserved unless IT explicitly approves changing it)"
} else {
  Report-Check -Status 'WARN' -Check 'Windows Network Profile' -Detail "Interface '$InterfaceAlias' not found or disconnected"
}

# 2-3 & 6. Firewall Rules via netsh (works read-only non-elevated and elevated)
$InboundRules = Parse-NetshInboundRules
if ($InboundRules.Count -eq 0) {
  Report-Check -Status 'WARN' -Check 'Firewall Rule Enumeration' -Detail 'Unable to read Windows Defender Firewall rules (run in Administrator PowerShell).'
} else {
  $ActiveMySqlRules = @(
    $InboundRules | Where-Object {
      $_.Enabled -eq 'Yes' -and $_.Action -eq 'Allow' -and (
        $_.RuleName -match '^(mysqld|Port 3306|Port 33060|MySQL)' -or
        $_.LocalPort -in @('3306', '33060')
      )
    }
  )
  if ($ActiveMySqlRules.Count -eq 0) {
    Report-Check -Status 'PASS' -Check 'Inbound MySQL Firewall Rules' -Detail '0 active inbound Allow rules for mysqld / 3306 / 33060'
  } else {
    $Summary = ($ActiveMySqlRules | ForEach-Object { "$($_.RuleName)[$($_.Profiles),Port=$($_.LocalPort)]" }) -join '; '
    Report-Check -Status 'FAIL' -Check 'Inbound MySQL Firewall Rules' -Detail "$($ActiveMySqlRules.Count) active rule(s) must be disabled: $Summary"
  }

  $BroadNodeRules = @(
    $InboundRules | Where-Object {
      $_.Enabled -eq 'Yes' -and $_.Action -eq 'Allow' -and
      $_.RuleName -eq 'Node.js JavaScript Runtime'
    }
  )
  if ($BroadNodeRules.Count -eq 0) {
    Report-Check -Status 'PASS' -Check 'Broad Node.js Inbound Rules' -Detail '0 active broad Node.js JavaScript Runtime rules'
  } else {
    $Summary = ($BroadNodeRules | ForEach-Object { "$($_.RuleName)[$($_.Profiles),$($_.Protocol),Port=$($_.LocalPort),Remote=$($_.RemoteIP)]" }) -join '; '
    Report-Check -Status 'FAIL' -Check 'Broad Node.js Inbound Rules' -Detail "$($BroadNodeRules.Count) broad rule(s) must be disabled: $Summary"
  }

  $AppFwRules = @(
    $InboundRules | Where-Object {
      $_.Enabled -eq 'Yes' -and $_.Action -eq 'Allow' -and (
        $_.RuleName -like 'ExitExam Prep*' -or
        $_.LocalPort -in @([string]$AppPort, [string]$HttpsPort)
      )
    }
  )
  if ($AppFwRules.Count -eq 0) {
    Report-Check -Status 'WARN' -Check 'Scoped Application Firewall Rules' -Detail "No scoped inbound allow rule configured yet for TCP $HttpsPort (or temporary TCP $AppPort)"
  } else {
    foreach ($R in $AppFwRules) {
      $ScopeStatus = if ($R.RemoteIP -eq 'Any' -or -not $R.RemoteIP) { 'FAIL' } elseif ($R.LocalPort -eq [string]$AppPort) { 'WARN' } else { 'PASS' }
      Report-Check -Status $ScopeStatus -Check "App Firewall Rule ($($R.RuleName))" -Detail "Profile=$($R.Profiles), Port=$($R.LocalPort), RemoteIP=$($R.RemoteIP)"
    }
  }
}

# 4. MySQL Listening Addresses (3306 & 33060) and my.ini check
foreach ($DbPort in @(3306, 33060)) {
  $DbListeners = @(Get-NetTCPConnection -LocalPort $DbPort -State Listen -ErrorAction SilentlyContinue)
  if ($DbListeners.Count -eq 0) {
    $PortStatus = if ($DbPort -eq 33060) { 'PASS' } else { 'WARN' }
    Report-Check -Status $PortStatus -Check "MySQL TCP $DbPort Listener" -Detail 'Not listening'
  } else {
    $Addrs = ($DbListeners | Select-Object -ExpandProperty LocalAddress -Unique) -join ', '
    $Wildcard = $DbListeners | Where-Object { $_.LocalAddress -in @('0.0.0.0', '::') }
    if ($Wildcard) {
      Report-Check -Status 'FAIL' -Check "MySQL TCP $DbPort Listener" -Detail "Listening on wildcard ($Addrs). Configure bind-address / mysqlx-bind-address = 127.0.0.1 in my.ini"
    } else {
      Report-Check -Status 'PASS' -Check "MySQL TCP $DbPort Listener" -Detail "Loopback-only ($Addrs)"
    }
  }
}

$MyIniPath = 'C:\ProgramData\MySQL\MySQL Server 8.4\my.ini'
if (Test-Path $MyIniPath -ErrorAction SilentlyContinue) {
  $BindLine = Select-String -Path $MyIniPath -Pattern '^\s*bind-address\s*=' -ErrorAction SilentlyContinue | Select-Object -First 1
  $XBindLine = Select-String -Path $MyIniPath -Pattern '^\s*mysqlx[-_]bind[-_]address\s*=|^\s*(skip[-_]mysqlx|mysqlx\s*=\s*0)' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($BindLine -and $XBindLine) {
    Report-Check -Status 'PASS' -Check 'MySQL my.ini Isolation' -Detail "$($BindLine.Line.Trim()) ; $($XBindLine.Line.Trim())"
  } else {
    Report-Check -Status 'FAIL' -Check 'MySQL my.ini Isolation' -Detail 'Missing bind-address = 127.0.0.1 and/or mysqlx-bind-address = 127.0.0.1 in my.ini'
  }
} else {
  Report-Check -Status 'WARN' -Check 'MySQL my.ini Isolation' -Detail 'Cannot inspect C:\ProgramData\MySQL\MySQL Server 8.4\my.ini without elevation or file access'
}

# 5. Application Listening Addresses (3000 & 443)
foreach ($WebPort in @($AppPort, $HttpsPort)) {
  $WebListeners = @(Get-NetTCPConnection -LocalPort $WebPort -State Listen -ErrorAction SilentlyContinue)
  if ($WebListeners.Count -eq 0) {
    Report-Check -Status 'WARN' -Check "App TCP $WebPort Listener" -Detail 'Not currently listening (normal when stopped pre-cutover)'
  } else {
    $Details = ($WebListeners | ForEach-Object {
      $ProcName = (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName
      "$($_.LocalAddress):$($_.LocalPort) ($ProcName PID=$($_.OwningProcess))"
    }) -join ', '
    $Status = if ($WebPort -eq $AppPort -and ($WebListeners | Where-Object { $_.LocalAddress -in @('0.0.0.0', '::') })) { 'WARN' } else { 'PASS' }
    Report-Check -Status $Status -Check "App TCP $WebPort Listener" -Detail $Details
  }
}

# 7. Existing Startup Task & Principal
$Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $Task) {
  Report-Check -Status 'WARN' -Check "Scheduled Task ($TaskName)" -Detail 'Not registered yet (pending authorized Administrator cutover)'
} else {
  $PrincipalUser = $Task.Principal.UserId
  $ExecPath = ($Task.Actions | Select-Object -First 1).Execute
  $TaskArgs = ($Task.Actions | Select-Object -First 1).Arguments
  $WorkDir = ($Task.Actions | Select-Object -First 1).WorkingDirectory
  $PrivStatus = if ($PrincipalUser -match 'SYSTEM') { 'WARN' } else { 'PASS' }
  Report-Check -Status $PrivStatus -Check "Scheduled Task ($TaskName)" -Detail "State=$($Task.State), Principal=$PrincipalUser, Execute=$ExecPath, WorkingDir=$WorkDir, Args=$TaskArgs"
}

# 8. Required Project Files & Build Artifacts (no secret values printed)
$RequiredPaths = @(
  '.next\BUILD_ID',
  '.env.local',
  'drizzle\mysql\0001_tidy_inertia.sql',
  'scripts\ops\start-production.ps1',
  'scripts\ops\stop-production.ps1',
  'scripts\ops\status-production.ps1',
  'scripts\ops\configure-windows-lan.ps1',
  'scripts\ops\backup-mysql.ps1',
  'docs\OPERATIONS_WINDOWS_LAN.md'
)
$Missing = @($RequiredPaths | Where-Object { -not (Test-Path (Join-Path $RepoRoot $_)) })
if ($Missing.Count -eq 0) {
  Report-Check -Status 'PASS' -Check 'Project & Build Artifacts' -Detail "All $($RequiredPaths.Count) required scripts, migration SQL, .env.local, and .next\BUILD_ID exist"
} else {
  Report-Check -Status 'FAIL' -Check 'Project & Build Artifacts' -Detail "Missing: $($Missing -join ', ')"
}

# 9. Production HTTPS Documentation Check
$OpsDoc = Join-Path $RepoRoot 'docs\OPERATIONS_WINDOWS_LAN.md'
if (Test-Path $OpsDoc) {
  $DocText = Get-Content $OpsDoc -Raw
  $HasArch = ($DocText -match 'HTTPS TCP 443' -and $DocText -match 'localhost HTTP TCP 3000' -and $DocText -match 'BETTER_AUTH_TRUSTED_ORIGINS' -and $DocText -match 'bind-address = 127\.0\.0\.1')
  if ($HasArch) {
    Report-Check -Status 'PASS' -Check 'HTTPS & Isolation Docs' -Detail 'docs/OPERATIONS_WINDOWS_LAN.md documents TLS 443 proxy, localhost 3000 binding, trusted origins, and MySQL isolation'
  } else {
    Report-Check -Status 'FAIL' -Check 'HTTPS & Isolation Docs' -Detail 'docs/OPERATIONS_WINDOWS_LAN.md is missing required HTTPS or MySQL isolation guidance'
  }
}

Write-Output '===================================================================='
Write-Output ("Summary: PASS={0} | WARN={1} | FAIL={2}" -f $PassCount, $WarnCount, $FailCount)
if (-not $IsAdmin) {
  Write-Output 'Note: To run with full Administrator visibility, open elevated PowerShell and execute:'
  Write-Output '      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\preflight-security.ps1'
}
Write-Output '===================================================================='

if ($FailCount -gt 0) { exit 2 }
exit 0
