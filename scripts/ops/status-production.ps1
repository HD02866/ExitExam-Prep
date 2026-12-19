<#
.SYNOPSIS
  Reports MySQL84 service, Next.js production server, port bindings, health check, and resource usage.
#>
[CmdletBinding()]
param(
  [int]$Port = 3000
)

$ErrorActionPreference = 'Continue'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$PidFile = Join-Path $RepoRoot 'logs\production.pid'

Write-Output '=== ExitExam Prep Production Status ==='

$MySqlSvc = Get-Service -Name 'MySQL84' -ErrorAction SilentlyContinue
if ($MySqlSvc) {
  Write-Output "MySQL84 Service : $($MySqlSvc.Status) (StartType: $($MySqlSvc.StartType))"
} else {
  Write-Output 'MySQL84 Service : Unavailable (run elevated or check TCP 3306)'
}

$Listeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($Listeners) {
  foreach ($L in $Listeners) {
    $Proc = Get-Process -Id $L.OwningProcess -ErrorAction SilentlyContinue
    $MemMb = if ($Proc) { [math]::Round($Proc.WorkingSet64 / 1MB, 1) } else { 0 }
    Write-Output "Web Listener    : $($L.LocalAddress):$($L.LocalPort) | PID=$($L.OwningProcess) | Process=$($Proc.ProcessName) | RSS=${MemMb}MB"
  }
} else {
  Write-Output "Web Listener    : Not listening on port $Port"
}

if (Test-Path $PidFile) {
  Write-Output "Tracked PID File: $((Get-Content $PidFile | Select-Object -First 1).Trim())"
}

try {
  $Health = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/auth/get-session" -UseBasicParsing -TimeoutSec 3
  Write-Output "Auth HealthCheck: HTTP $($Health.StatusCode)"
} catch {
  Write-Output "Auth HealthCheck: Unreachable ($($_.Exception.Message))"
}

$LanIps = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.PrefixOrigin -ne 'WellKnown' -and $_.IPAddress -notlike '169.254.*' }
foreach ($Ip in $LanIps) {
  Write-Output "LAN Endpoint    : http://$($Ip.IPAddress):$Port ($($Ip.InterfaceAlias))"
}

$OsInfo = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
if ($OsInfo) {
  $FreeRamMb = [math]::Round($OsInfo.FreePhysicalMemory / 1024, 1)
  $TotalRamMb = [math]::Round($OsInfo.TotalVisibleMemorySize / 1024, 1)
  Write-Output "Server Memory   : Free=${FreeRamMb}MB / Total=${TotalRamMb}MB"
}
