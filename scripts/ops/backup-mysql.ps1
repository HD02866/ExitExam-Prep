<#
.SYNOPSIS
  Creates a timestamped, non-locking mysqldump backup of exitexam_prep outside the workspace and prints SHA-256.
#>
[CmdletBinding()]
param(
  [string]$BackupDir = 'C:\Users\mmm\Desktop\ExitExam Prep Backups',
  [string]$DatabaseName = 'exitexam_prep'
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$EnvFile = Join-Path $RepoRoot '.env.local'
$MysqldumpExe = 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysqldump.exe'

if (-not (Test-Path $MysqldumpExe)) {
  throw "mysqldump.exe not found at $MysqldumpExe"
}
if (-not (Test-Path $EnvFile)) {
  throw ".env.local not found at $EnvFile"
}

$DbUrlRaw = $null
foreach ($Line in Get-Content $EnvFile) {
  if ($Line -match '^\s*MYSQL_DATABASE_URL\s*=\s*(.+)$') {
    $DbUrlRaw = $Matches[1].Trim().Trim('"').Trim("'")
    break
  }
}
if (-not $DbUrlRaw) {
  throw 'MYSQL_DATABASE_URL is not configured in .env.local'
}

$Uri = [System.Uri]$DbUrlRaw
$UserInfo = $Uri.UserInfo -split ':', 2
$DbUser = [System.Uri]::UnescapeDataString($UserInfo[0])
$DbPass = if ($UserInfo.Length -gt 1) { [System.Uri]::UnescapeDataString($UserInfo[1]) } else { '' }
$DbHost = $Uri.Host
$DbPort = if ($Uri.Port -gt 0) { $Uri.Port } else { 3306 }

New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
$Stamp = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$BackupPath = Join-Path $BackupDir "${DatabaseName}_backup_${Stamp}.sql"

$TempCnf = Join-Path $env:TEMP ("exitexam_dump_{0}.cnf" -f [guid]::NewGuid().ToString('N'))
@(
  '[client]'
  "host=$DbHost"
  "port=$DbPort"
  "user=$DbUser"
  "password=$DbPass"
) | Set-Content -Path $TempCnf -Encoding Ascii

try {
  & $MysqldumpExe `
    "--defaults-extra-file=$TempCnf" `
    '--single-transaction' `
    '--routines' `
    '--triggers' `
    '--events' `
    '--set-gtid-purged=OFF' `
    '--no-tablespaces' `
    "--result-file=$BackupPath" `
    $DatabaseName

  if ($LASTEXITCODE -ne 0) {
    throw "mysqldump exited with code $LASTEXITCODE"
  }

  $Hash = (Get-FileHash -Path $BackupPath -Algorithm SHA256).Hash
  $SizeBytes = (Get-Item $BackupPath).Length
  Write-Output "Backup created : $BackupPath"
  Write-Output "Size (bytes)   : $SizeBytes"
  Write-Output "SHA-256        : $Hash"
} finally {
  Remove-Item -Path $TempCnf -Force -ErrorAction SilentlyContinue
}
