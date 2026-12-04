$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$config = Join-Path $root '.planner\backup-connection.dpapi'
$keyFile = Join-Path $root '.planner\cloud-backup.key'
$python = Join-Path $root 'backend\.venv\Scripts\python.exe'
$client = Join-Path $root '.tools\postgres-client\bin'
Add-Type -AssemblyName System.Security
try {
  if (-not (Test-Path -LiteralPath $config) -or -not (Test-Path -LiteralPath $keyFile)) { throw 'Configure o backup local antes de executar.' }
  $protected = [IO.File]::ReadAllBytes($config)
  $bytes = [Security.Cryptography.ProtectedData]::Unprotect($protected, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  $env:GYM_DATABASE_URL = [Text.Encoding]::UTF8.GetString($bytes)
  $env:GYM_BACKUP_KEY = [IO.File]::ReadAllText($keyFile).Trim()
  $env:Path = $client + ';' + $env:Path
  & $python -B -m gym_tracker.cloud_backup --directory (Join-Path $root 'local_backups\cloud')
  if ($LASTEXITCODE -ne 0) { throw 'O backup local nao foi concluido.' }
  @{succeeded=$true;createdAt=[DateTime]::UtcNow.ToString('o');destination=(Join-Path $root 'local_backups\cloud')} |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root '.planner\last-local-backup.json') -Encoding UTF8
} catch {
  Write-Error 'Backup local nao concluido. Confira a configuracao privada, a internet e o cliente PostgreSQL.'
  exit 1
} finally {
  Remove-Item Env:\GYM_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:\GYM_BACKUP_KEY -ErrorAction SilentlyContinue
  if ($null -ne $bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
}
