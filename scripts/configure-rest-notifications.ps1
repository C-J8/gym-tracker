param([ValidateSet('prepare','probe','activate','check')][string]$Action = 'check')
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Add-Type -AssemblyName System.Security
try {
  $protected = [IO.File]::ReadAllBytes((Join-Path $root '.planner\backup-connection.dpapi'))
  $bytes = [Security.Cryptography.ProtectedData]::Unprotect($protected,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  $env:GYM_DATABASE_URL = [Text.Encoding]::UTF8.GetString($bytes)
  & (Join-Path $root 'backend\.venv\Scripts\python.exe') -B (Join-Path $root 'scripts\configure-rest-notifications.py') $Action
  if ($LASTEXITCODE -ne 0) { throw 'Configuracao nao concluida.' }
} catch {
  Write-Error 'Configuracao das notificacoes nao concluida; credenciais nao foram exibidas.'
  exit 1
} finally {
  Remove-Item Env:\GYM_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue
  if ($null -ne $bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
}
