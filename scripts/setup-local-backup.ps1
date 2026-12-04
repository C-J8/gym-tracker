$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Security
$form = New-Object Windows.Forms.Form
$form.Text = 'Academia - configurar backup somente local'
$form.Size = New-Object Drawing.Size(650,280)
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$label = New-Object Windows.Forms.Label
$label.Text = 'Cole o valor de GYM_DATABASE_URL do Environment privado do Render. A conexao sera protegida pelo Windows e guardada somente neste computador.'
$label.Location = New-Object Drawing.Point(18,18)
$label.Size = New-Object Drawing.Size(600,52)
$field = New-Object Windows.Forms.TextBox
$field.Location = New-Object Drawing.Point(18,80)
$field.Size = New-Object Drawing.Size(600,24)
$field.UseSystemPasswordChar = $true
$daily = New-Object Windows.Forms.CheckBox
$daily.Text = 'Agendar backup local diario as 03:00, quando este usuario estiver conectado'
$daily.Location = New-Object Drawing.Point(18,120)
$daily.Size = New-Object Drawing.Size(600,28)
$daily.Checked = $true
$save = New-Object Windows.Forms.Button
$save.Text = 'Salvar neste computador'
$save.Location = New-Object Drawing.Point(18,170)
$save.Size = New-Object Drawing.Size(210,32)
$cancel = New-Object Windows.Forms.Button
$cancel.Text = 'Cancelar'
$cancel.Location = New-Object Drawing.Point(245,170)
$cancel.Size = New-Object Drawing.Size(100,32)
$cancel.Add_Click({ $form.Close() })
$save.Add_Click({
  try {
    $value = $field.Text.Trim()
    $parsed = $null
    if (-not [Uri]::TryCreate($value, [UriKind]::Absolute, [ref]$parsed) -or
        $parsed.Scheme -notmatch '^postgres(ql)?(\+psycopg)?$' -or -not $parsed.UserInfo -or -not $parsed.Host) {
      [Windows.Forms.MessageBox]::Show('Use a conexao completa do banco, que comeca com postgresql://. O endereco do app nao serve neste campo.') | Out-Null
      return
    }
    $runtime = Join-Path $root '.planner'
    New-Item -ItemType Directory -Path $runtime -Force | Out-Null
    $keyFile = Join-Path $runtime 'cloud-backup.key'
    if (-not (Test-Path -LiteralPath $keyFile)) {
      $python = Join-Path $root 'backend\.venv\Scripts\python.exe'
      & $python -B -c "from cryptography.fernet import Fernet; from pathlib import Path; import sys; f=Path(sys.argv[1]).open('xb'); f.write(Fernet.generate_key()); f.close()" $keyFile
      if ($LASTEXITCODE -ne 0) { throw 'Chave de backup indisponivel.' }
    }
    $raw = [Text.Encoding]::UTF8.GetBytes($value)
    $protected = [Security.Cryptography.ProtectedData]::Protect($raw, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [IO.File]::WriteAllBytes((Join-Path $runtime 'backup-connection.dpapi'), $protected)
    [Array]::Clear($raw,0,$raw.Length)
    $arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + (Join-Path $root 'scripts\backup-local.ps1') + '"'
    $existing = Get-ScheduledTask -TaskName 'Academia-Backup-Local' -ErrorAction SilentlyContinue
    if ($existing -and (@($existing.Actions).Count -ne 1 -or $existing.Actions[0].Arguments -ne $arguments -or $existing.Actions[0].Execute -ne 'powershell.exe')) {
      throw 'Existe uma tarefa de outra instalacao com esse nome.'
    }
    if ($daily.Checked) {
      $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
      $trigger = New-ScheduledTaskTrigger -Daily -At '03:00'
      $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
      Register-ScheduledTask -TaskName 'Academia-Backup-Local' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Backup criptografado do Supabase salvo somente neste computador.' -Force | Out-Null
    } elseif ($existing) {
      Unregister-ScheduledTask -TaskName 'Academia-Backup-Local' -Confirm:$false
    }
    @{configured=$true;daily=$daily.Checked;configuredAt=[DateTime]::UtcNow.ToString('o');user=([Security.Principal.WindowsIdentity]::GetCurrent().Name)} |
      ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runtime 'local-backup-setup.json') -Encoding UTF8
    $field.Clear()
    $form.DialogResult = [Windows.Forms.DialogResult]::OK
    $form.Close()
  } catch {
    [Windows.Forms.MessageBox]::Show('Nao foi possivel concluir a configuracao. A conexao nao foi exibida nem enviada ao GitHub.') | Out-Null
  }
})
$form.Controls.AddRange(@($label,$field,$daily,$save,$cancel))
$form.AcceptButton = $save
$result = $form.ShowDialog()
if ($result -eq [Windows.Forms.DialogResult]::OK) { Write-Output 'Backup local configurado; nenhum valor privado foi exibido.' } else { exit 1 }
