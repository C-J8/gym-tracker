$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$client = Join-Path $root '.tools\postgres-client\bin'
if (Test-Path -LiteralPath (Join-Path $client 'pg_dump.exe')) {
  & (Join-Path $client 'pg_dump.exe') --version
  if ($LASTEXITCODE -eq 0) { exit 0 }
}
$download = Join-Path $root '.tools\downloads\postgresql-17.12-3-windows-x64-binaries.zip'
$expected = '6ae2465747d38647b156ad2465b16a3e463e88e4b22bd8e154333144c7b04ef4'
New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($download)) -Force | Out-Null
New-Item -ItemType Directory -Path $client -Force | Out-Null
if (-not (Test-Path -LiteralPath $download)) {
  Invoke-WebRequest -UseBasicParsing -Uri 'https://get.enterprisedb.com/postgresql/postgresql-17.12-3-windows-x64-binaries.zip' -OutFile $download
}
if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'Checksum do cliente PostgreSQL divergente.' }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($download)
try {
  foreach ($entry in $zip.Entries) {
    if ($entry.FullName -match '^pgsql/bin/[^/]+$' -and
        ($entry.Name -in @('pg_dump.exe','pg_restore.exe','psql.exe') -or $entry.Name.EndsWith('.dll'))) {
      $destination = [IO.Path]::GetFullPath((Join-Path $client $entry.Name))
      if ([IO.Path]::GetDirectoryName($destination) -ine $client) { throw 'Caminho inesperado no arquivo do cliente.' }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destination, $true)
    }
  }
} finally { $zip.Dispose() }
& (Join-Path $client 'pg_dump.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'Cliente PostgreSQL indisponivel.' }
@{version='17.12-3';source='https://get.enterprisedb.com/postgresql/postgresql-17.12-3-windows-x64-binaries.zip';sha256=$expected} |
  ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root '.tools\postgres-client\manifest.json') -Encoding UTF8
$checkedDownload = [IO.Path]::GetFullPath($download)
if ($checkedDownload.StartsWith((Join-Path $root '.tools\downloads\'), [StringComparison]::OrdinalIgnoreCase)) {
  Remove-Item -LiteralPath $checkedDownload -Force
}
Write-Output 'Cliente de backup instalado; nenhum servidor PostgreSQL foi instalado.'
