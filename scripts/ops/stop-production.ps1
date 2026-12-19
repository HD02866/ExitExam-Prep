<#
.SYNOPSIS
  Cleanly stops the tracked ExitExam Prep production Next.js process.
#>
[CmdletBinding()]
param(
  [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$PidFile = Join-Path $RepoRoot 'logs\production.pid'

$StoppedAny = $false

if (Test-Path $PidFile) {
  $RawPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
  if ($RawPid -match '^\d+$') {
    $TargetPid = [int]$RawPid
    $Proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if ($Proc -and $Proc.ProcessName -like 'node*') {
      Stop-Process -Id $TargetPid -Force
      Write-Output "Stopped ExitExam Prep server process (PID $TargetPid)."
      $StoppedAny = $true
    }
  }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

# Fallback: stop only Node.js listeners bound specifically to $Port
$Listeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
foreach ($Listener in $Listeners) {
  $Proc = Get-Process -Id $Listener.OwningProcess -ErrorAction SilentlyContinue
  if ($Proc -and $Proc.ProcessName -like 'node*') {
    Stop-Process -Id $Proc.Id -Force
    Write-Output "Stopped Node listener on port $Port (PID $($Proc.Id))."
    $StoppedAny = $true
  }
}

if (-not $StoppedAny) {
  Write-Output "No ExitExam Prep Node server was running on port $Port."
}
