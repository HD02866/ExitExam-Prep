<#
.SYNOPSIS
  Interactive, idempotent Windows Defender Firewall & Startup Task setup for ExitExam Prep.
.DESCRIPTION
  Run in an elevated Administrator PowerShell prompt ONLY after university IT confirms
  the approved remote subnet and application port:
    1. Preserves the existing Windows Ethernet network profile (NEVER switches Public to Private).
    2. Never enables File/Printer Sharing, Network Discovery, or remote management services.
    3. Disables overly broad inbound 'Node.js JavaScript Runtime' rules (LocalPort Any).
    4. Disables all inbound MySQL/mysqld/Laragon allow rules (3306 / 33060 / mysqld.exe).
    5. Creates a single narrow inbound TCP rule restricted by -ApprovedRemoteSubnet and -Port
       (443 for production HTTPS proxy, or 3000 ONLY with -ConfirmTemporaryHttpTesting).
    6. Registers Scheduled Task 'ExitExamPrepServer' with a configurable least-privilege account.
    7. Displays the exact change plan and requires explicit typed 'APPLY' confirmation.
#>
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, HelpMessage = 'University-IT-approved CIDR subnet, e.g. 10.140.8.0/24')]
  [string]$ApprovedRemoteSubnet,

  [Parameter(Mandatory = $true, HelpMessage = 'Application port: 443 (HTTPS production) or 3000 (temporary HTTP testing only)')]
  [ValidateSet(443, 3000)]
  [int]$Port,

  [switch]$ConfirmTemporaryHttpTesting,

  [string]$InterfaceAlias = 'Ethernet',

  [string]$TaskName = 'ExitExamPrepServer',

  [string]$TaskAccount = 'NT AUTHORITY\SYSTEM'
)

$ErrorActionPreference = 'Stop'

# Refuse wildcard / unrestricted remote address scopes
$TrimmedSubnet = $ApprovedRemoteSubnet.Trim()
if (
  -not $TrimmedSubnet -or
  $TrimmedSubnet -in @('*', 'Any', 'any', '0.0.0.0/0', '::/0') -or
  $TrimmedSubnet -notmatch '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})/(\d{1,2})$'
) {
  throw "Invalid -ApprovedRemoteSubnet '$ApprovedRemoteSubnet'. An explicit, non-wildcard IPv4 CIDR (e.g., 10.20.30.0/24) approved by university IT is required."
}

$Octets = @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3], [int]$Matches[4])
$Prefix = [int]$Matches[5]
if (($Octets | Where-Object { $_ -lt 0 -or $_ -gt 255 }).Count -gt 0 -or $Prefix -lt 8 -or $Prefix -gt 32) {
  throw "Invalid IPv4 CIDR '$TrimmedSubnet'. Octets must be 0..255 and prefix length must be between /8 and /32."
}

if ($Port -eq 3000 -and -not $ConfirmTemporaryHttpTesting) {
  throw "TCP 3000 is allowed ONLY for controlled temporary HTTP testing. Pass -ConfirmTemporaryHttpTesting explicitly or configure -Port 443 for HTTPS production."
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$StartScript = Join-Path $RepoRoot 'scripts\ops\start-production.ps1'
if (-not (Test-Path $StartScript)) {
  throw "Missing startup script: $StartScript"
}

$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) {
  throw "PowerShell executable not found at $PsExe"
}

# Inspect existing connection profile without modifying it
$ConnProfile = Get-NetConnectionProfile -InterfaceAlias $InterfaceAlias -ErrorAction SilentlyContinue
$PreservedProfile = if ($ConnProfile) { [string]$ConnProfile.NetworkCategory } else { 'Public' }

# Identify rules to disable (idempotent: only currently enabled Allow rules)
$BroadNodeRules = @(
  Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue |
    Where-Object {
      $_.Enabled -eq 'True' -and $_.Action -eq 'Allow' -and (
        $_.DisplayName -eq 'Node.js JavaScript Runtime' -or
        ((($_ | Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue).Program -like '*\node.exe') -and
         (($_ | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue).LocalPort -eq 'Any'))
      )
    }
)

$BroadMySqlRules = @(
  Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue |
    Where-Object {
      $_.Enabled -eq 'True' -and $_.Action -eq 'Allow' -and (
        $_.DisplayName -match '^(mysqld|Port 3306|Port 33060|MySQL)' -or
        (($_ | Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue).Program -like '*\mysqld.exe') -or
        ((($_ | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue).LocalPort) -in @('3306', '33060'))
      )
    }
)

$WebRuleName = "ExitExam Prep Web (TCP $Port Scoped)"
$OppositePort = if ($Port -eq 443) { 3000 } else { 443 }
$OppositeRuleName = "ExitExam Prep Web (TCP $OppositePort Scoped)"
$OldPrivateRuleName = "ExitExam Prep Web (TCP $Port Private)"

Write-Output '===================================================================='
Write-Output '  ExitExam Prep — Proposed Elevated Windows Security Changes'
Write-Output '===================================================================='
Write-Output "Network Interface        : $InterfaceAlias (Preserved Profile: $PreservedProfile — NO CHANGE)"
Write-Output "Application Port         : TCP $Port $(if ($Port -eq 3000) { '[TEMPORARY HTTP TESTING ONLY]' } else { '[HTTPS REVERSE PROXY]' })"
Write-Output "Approved Remote Subnet   : $TrimmedSubnet"
Write-Output "Firewall Rule Name       : $WebRuleName (Profile=$PreservedProfile, RemoteAddress=$TrimmedSubnet)"
Write-Output "Broad Node.js Rules Off  : $($BroadNodeRules.Count) rule(s) to disable"
foreach ($R in $BroadNodeRules) {
  Write-Output "  - Disable: $($R.DisplayName) [Profile=$($R.Profile)]"
}
Write-Output "Broad MySQL Rules Off    : $($BroadMySqlRules.Count) rule(s) to disable (includes mysqld/Laragon/3306/33060)"
foreach ($R in $BroadMySqlRules) {
  $App = ($R | Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue).Program
  Write-Output "  - Disable: $($R.DisplayName) [Profile=$($R.Profile), Program=$App]"
}
Write-Output "Scheduled Task           : $TaskName (Account=$TaskAccount, Delay=PT15S, RestartCount=3)"
Write-Output "Task Working Directory   : $RepoRoot"
Write-Output "MySQL84 Service          : Set StartupType=Automatic (my.ini NOT modified by this script)"
Write-Output '===================================================================='

if ($TaskAccount -eq 'NT AUTHORITY\SYSTEM') {
  Write-Warning 'Running Scheduled Task as NT AUTHORITY\SYSTEM grants high OS privilege. Consider creating a least-privilege local service account and passing -TaskAccount.'
}

$Confirmation = Read-Host 'Type APPLY to execute these exact changes (anything else aborts safely)'
if ($Confirmation -cne 'APPLY') {
  Write-Output 'Aborted by administrator. Zero firewall or Scheduled Task changes were made.'
  exit 1
}

# 1. Disable broad Node.js inbound rules
foreach ($Rule in $BroadNodeRules) {
  Disable-NetFirewallRule -Name $Rule.Name
  Write-Output "Disabled broad Node.js rule: $($Rule.DisplayName) [$($Rule.Profile)]"
}

# 2. Disable all MySQL / mysqld / Laragon inbound allow rules
foreach ($Rule in $BroadMySqlRules) {
  Disable-NetFirewallRule -Name $Rule.Name
  Write-Output "Disabled inbound MySQL rule: $($Rule.DisplayName) [$($Rule.Profile)]"
}

# 3. Clean up legacy unscoped Private rule or opposite-port rule if transitioning 3000 -> 443
foreach ($StaleName in @($OldPrivateRuleName, 'ExitExam Prep Web (TCP 3000 Private)', $OppositeRuleName)) {
  if (Get-NetFirewallRule -DisplayName $StaleName -ErrorAction SilentlyContinue) {
    Remove-NetFirewallRule -DisplayName $StaleName
    Write-Output "Removed superseded firewall rule: $StaleName"
  }
}

# 4. Create or replace narrow scoped application firewall rule on preserved profile
if (Get-NetFirewallRule -DisplayName $WebRuleName -ErrorAction SilentlyContinue) {
  Remove-NetFirewallRule -DisplayName $WebRuleName
}
New-NetFirewallRule `
  -DisplayName $WebRuleName `
  -Direction Inbound `
  -Action Allow `
  -Protocol TCP `
  -LocalPort $Port `
  -RemoteAddress $TrimmedSubnet `
  -Profile $PreservedProfile | Out-Null
Write-Output "Configured scoped firewall rule '$WebRuleName' (Profile=$PreservedProfile, RemoteAddress=$TrimmedSubnet, TCP/$Port)."

# 5. Ensure MySQL84 service starts automatically (does NOT restart MySQL or edit my.ini)
Set-Service -Name 'MySQL84' -StartupType Automatic

# 6. Register idempotent Windows Scheduled Task
$BindHost = if ($Port -eq 443) { '127.0.0.1' } else { '0.0.0.0' }
$TaskArg = "-NoProfile -ExecutionPolicy Bypass -File `"$StartScript`" -Port 3000 -BindHost $BindHost -Foreground"

$Action = New-ScheduledTaskAction `
  -Execute $PsExe `
  -Argument $TaskArg `
  -WorkingDirectory $RepoRoot

$Trigger = New-ScheduledTaskTrigger -AtStartup
$Trigger.Delay = 'PT15S'

$Principal = New-ScheduledTaskPrincipal -UserId $TaskAccount -LogonType ServiceAccount -RunLevel Limited
if ($TaskAccount -eq 'NT AUTHORITY\SYSTEM') {
  $Principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
}

$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Principal $Principal `
  -Settings $Settings `
  -Force | Out-Null

Write-Output "Registered Scheduled Task '$TaskName' (Account=$TaskAccount, BindHost=$BindHost, MultipleInstances=IgnoreNew)."
