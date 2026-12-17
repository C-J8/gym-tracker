# Backup somente no computador

As cópias do banco da Academia são exportadas do Supabase e criptografadas antes
de serem salvas em `local_backups/cloud/`. Não há rotina de envio ao GitHub.

A cópia inclui as tabelas da aplicação e as funções privadas das notificações.
As chaves de envio também ficam dentro do arquivo criptografado; preserve a chave
local de recuperação para conseguir restaurá-las.

## Configurar no Windows

1. Execute **Configurar backup local.cmd**.
2. Cole na janela o valor de `GYM_DATABASE_URL` do Environment privado do Render.
3. Escolha se deseja o agendamento diário às 03:00 e salve.

A conexão fica protegida pelo Windows (DPAPI), vinculada ao usuário atual. A chave
de criptografia dos arquivos fica em `.planner/cloud-backup.key`; preserve também
a cópia privada de recuperação. Nenhum desses arquivos entra no Git.

O agendamento usa a tarefa **Academia-Backup-Local**. O PC precisa estar ligado,
com internet e o usuário conectado. Uma execução perdida pode ocorrer quando o
computador voltar a estar disponível. A Academia na nuvem funciona com o PC desligado.

O backup usa o cliente portátil PostgreSQL 17, sem instalar um servidor e sem
depender do Docker. Os clientes vêm do distribuidor indicado pelo PostgreSQL e
têm o SHA-256 conferido. Para reinstalar, execute `scripts/install-backup-client.ps1`.

Para uma cópia manual, execute **Fazer backup local.cmd**, ou use o terminal:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/backup-local.ps1
```

As cópias locais são preservadas. O backup da migração permanece separado dos
novos arquivos. Código salvo no GitHub não substitui o backup do banco.

## Conferir a restauração

```powershell
backend/.venv/Scripts/python.exe scripts/verify-local-backup.py
```

Esse teste usa Docker somente para criar um PostgreSQL temporário, sem portas,
rede ou volumes persistentes. Ele restaura, confere as tabelas e remove o contêiner.
Nenhum banco existente é sobrescrito, e o dump descriptografado não é gravado em disco.

Para restaurar em outra instalação, primeiro teste numa base descartável. Ao usar
Supabase, reaplique `deployment/gym/private-api-boundary.sql`, confira as permissões
e mantenha o Data API desativado.
