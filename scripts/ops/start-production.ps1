<#
.SYNOPSIS
  Starts the ExitExam Prep Next.js production server safely.
.DESCRIPTION
  - Verifies production build (.next\BUILD_ID) exists (never runs next dev).
  - Waits for MySQL (127.0.0.1:3306) before starting Next.js.
  - Prevents duplicate server processes using TCP listener + PID checks.
  - Does NOT automatically trust arbitrary network interfaces in production:
    uses explicit BETTER_AUTH_URL / NEXT_PUBLIC_APP_URL / BETTER_AUTH_TRUSTED_ORIGINS
    from .env.local or -PublicOrigin / -TrustedOrigins. Pass -AllowDetectedLanOrigin
    ONLY for controlled temporary lab HTTP testing.
#>
[CmdletBinding()]
param(
  [int]$Port = 3000,
  [ValidateSet('127.0.0.1', '0.0.0.0')]
  [string]$BindHost = '127.0.0.1',
  [string]$PublicOrigin = '',
  [string[]]$TrustedOrigins = @(),
  [switch]$AllowDetectedLanOrigin,
  [switch]$Foreground,
  [int]$MySqlWaitSeconds = 30
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot

$LogDir = Join-Path $RepoRoot 'logs'
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$PidFile = Join-Path $LogDir 'production.pid'
$OutLog = Join-Path $LogDir 'production.out.log'
$ErrLog = Join-Path $LogDir 'production.err.log'

$BuildIdPath = Join-Path $RepoRoot '.next\BUILD_ID'
if (-not (Test-Path $BuildIdPath)) {
  throw "Production build missing (.next\BUILD_ID not found). Run 'npm.cmd run build' first."
}

$NextBin = Join-Path $RepoRoot 'node_modules\next\dist\bin\next'
if (-not (Test-Path $NextBin)) {
  throw "Next.js binary not found at $NextBin"
}

# Rotate oversized logs (>10 MB) to protect the 1 TB HDD & keep diagnostics readable
foreach ($LogFile in @($OutLog, $ErrLog)) {
  if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 10MB)) {
    $ArchiveName = "$LogFile.$(Get-Date -Format 'yyyyMMdd-HHmmss').bak"
    Move-Item -Path $LogFile -Destination $ArchiveName -Force
  }
}

# Single-instance guard: verify TCP listener and PID file
$ExistingListeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($ExistingListeners) {
  $ExistingPid = ($ExistingListeners | Select-Object -First 1).OwningProcess
  Write-Output "ExitExam Prep is already listening on port $Port (PID $ExistingPid). No duplicate process started."
  exit 0
}

if (Test-Path $PidFile) {
  $SavedPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
  if ($SavedPid -match '^\d+$') {
    $Proc = Get-Process -Id ([int]$SavedPid) -ErrorAction SilentlyContinue
    if ($Proc -and ($Proc.ProcessName -like 'node*' -or $Proc.ProcessName -like 'powershell*')) {
      Write-Output "ExitExam Prep process already running (PID $SavedPid)."
      exit 0
    }
  }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

# Wait for MySQL port 3306 readiness (important right after Windows boot)
$Deadline = (Get-Date).AddSeconds($MySqlWaitSeconds)
$MySqlReady = $false
while ((Get-Date) -lt $Deadline) {
  try {
    $Client = New-Object System.Net.Sockets.TcpClient
    $Async = $Client.BeginConnect('127.0.0.1', 3306, $null, $null)
    if ($Async.AsyncWaitHandle.WaitOne(1000, $false) -and $Client.Connected) {
      $MySqlReady = $true
      $Client.Close()
      break
    }
    $Client.Close()
  } catch {
    # Retry until deadline
  }
  Start-Sleep -Seconds 1
}

if (-not $MySqlReady) {
  throw "MySQL did not become reachable on 127.0.0.1:3306 within ${MySqlWaitSeconds}s. Ensure MySQL84 service is running."
}

# Load .env.local into process scope without printing secrets
$EnvFile = Join-Path $RepoRoot '.env.local'
if (Test-Path $EnvFile) {
  foreach ($Line in Get-Content $EnvFile) {
    $Trimmed = $Line.Trim()
    if (-not $Trimmed -or $Trimmed.StartsWith('#')) { continue }
    $EqIdx = $Trimmed.IndexOf('=')
    if ($EqIdx -lt 1) { continue }
    $Key = $Trimmed.Substring(0, $EqIdx).Trim()
    $Val = $Trimmed.Substring($EqIdx + 1).Trim()
    if (($Val.StartsWith('"') -and $Val.EndsWith('"')) -or ($Val.StartsWith("'") -and $Val.EndsWith("'"))) {
      $Val = $Val.Substring(1, $Val.Length - 2)
    }
    [Environment]::SetEnvironmentVariable($Key, $Val, 'Process')
  }
}

# Construct explicit Better Auth origins (preserve localhost/127.0.0.1 + explicit config only)
$TrustedList = New-Object System.Collections.Generic.List[string]
foreach ($BaseOrigin in @("http://localhost:$Port", "http://127.0.0.1:$Port", $env:BETTER_AUTH_URL, $env:NEXT_PUBLIC_APP_URL, $PublicOrigin)) {
  if ($BaseOrigin) {
    $Clean = $BaseOrigin.Trim().TrimEnd('/')
    if ($Clean -and -not $TrustedList.Contains($Clean)) {
      $TrustedList.Add($Clean)
    }
  }
}

if ($env:BETTER_AUTH_TRUSTED_ORIGINS) {
  foreach ($Extra in ($env:BETTER_AUTH_TRUSTED_ORIGINS -split ',')) {
    $Clean = $Extra.Trim().TrimEnd('/')
    if ($Clean -and -not $TrustedList.Contains($Clean)) {
      $TrustedList.Add($Clean)
    }
  }
}

foreach ($ExplicitOrigin in $TrustedOrigins) {
  $Clean = $ExplicitOrigin.Trim().TrimEnd('/')
  if ($Clean -and -not $TrustedList.Contains($Clean)) {
    $TrustedList.Add($Clean)
  }
}

# Opt-in only: temporary non-production LAN interface discovery when explicitly requested
if ($AllowDetectedLanOrigin) {
  $DetectedIps = @(
    Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Ethernet' -ErrorAction SilentlyContinue |
      Where-Object {
        $_.IPAddress -ne '127.0.0.1' -and
        $_.PrefixOrigin -ne 'WellKnown' -and
        $_.IPAddress -notlike '169.254.*'
      } |
      Select-Object -ExpandProperty IPAddress -Unique
  )
  foreach ($Ip in $DetectedIps) {
    $TempOrigin = "http://${Ip}:${Port}"
    if (-not $TrustedList.Contains($TempOrigin)) {
      $TrustedList.Add($TempOrigin)
    }
  }
  if ($DetectedIps.Count -gt 0 -and (-not $env:BETTER_AUTH_URL -or $env:BETTER_AUTH_URL -like 'http://localhost:*')) {
    [Environment]::SetEnvironmentVariable('BETTER_AUTH_URL', "http://$($DetectedIps[0]):${Port}", 'Process')
  }
} elseif ($PublicOrigin) {
  [Environment]::SetEnvironmentVariable('BETTER_AUTH_URL', $PublicOrigin.Trim().TrimEnd('/'), 'Process')
}

[Environment]::SetEnvironmentVariable('NODE_ENV', 'production', 'Process')
[Environment]::SetEnvironmentVariable('PORT', [string]$Port, 'Process')
[Environment]::SetEnvironmentVariable('HOSTNAME', $BindHost, 'Process')
[Environment]::SetEnvironmentVariable('BETTER_AUTH_TRUSTED_ORIGINS', ($TrustedList -join ','), 'Process')

$NodeExe = (Get-Command node -ErrorAction Stop).Source
$NodeArgs = @('node_modules\next\dist\bin\next', 'start', '-H', $BindHost, '-p', [string]$Port)

if ($Foreground) {
  Write-Output "[$(Get-Date -Format s)] Starting ExitExam Prep (foreground) on ${BindHost}:${Port} | TrustedOrigins=$($TrustedList -join ',')"
  try {
    $Child = Start-Process -FilePath $NodeExe `
      -ArgumentList "`"$NextBin`" start -H $BindHost -p $Port" `
      -WorkingDirectory $RepoRoot `
      -NoNewWindow `
      -RedirectStandardOutput $OutLog `
      -RedirectStandardError $ErrLog `
      -PassThru
    $Child.Id | Out-File -FilePath $PidFile -Encoding ascii -Force
    $Child.WaitForExit()
    $ExitCode = $Child.ExitCode
  } finally {
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  }
  exit $ExitCode
}

$Proc = Start-Process -FilePath $NodeExe `
  -ArgumentList "`"$NextBin`" start -H $BindHost -p $Port" `
  -WorkingDirectory $RepoRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $OutLog `
  -RedirectStandardError $ErrLog `
  -PassThru

$Proc.Id | Out-File -FilePath $PidFile -Encoding ascii -Force

# Probe HTTP readiness on loopback (up to 20s)
$Ready = $false
for ($i = 0; $i -lt 40; $i++) {
  if ($Proc.HasExited) { break }
  try {
    $Resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/auth/get-session" -UseBasicParsing -TimeoutSec 2
    if ($Resp.StatusCode -eq 200) {
      $Ready = $true
      break
    }
  } catch {
    Start-Sleep -Milliseconds 500
  }
}

if (-not $Ready) {
  if (-not $Proc.HasExited) {
    Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue
  }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  throw "Next.js production server failed readiness check (PID $($Proc.Id)). Inspect $ErrLog."
}

Write-Output "ExitExam Prep production server started (PID $($Proc.Id), Bind=${BindHost}:$Port). TrustedOrigins: $($TrustedList -join ', ')"
