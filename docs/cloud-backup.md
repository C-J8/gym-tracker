# Backup da Academia na nuvem

O backup local antigo é um arquivo histórico. Ele não recebe os novos treinos
registrados no Supabase. Código no GitHub também não substitui backup do banco.

A rotina `.github/workflows/cloud-backup.yml` exporta somente o schema `public`
com pg_dump 17 e criptografa o arquivo antes de enviá-lo como artifact. A retenção
é de 30 dias. O horário previsto é 06:00 UTC (03:00 em São Paulo).

Para ativar, configure no repositório `gym-tracker`, em Settings > Secrets and
variables > Actions:

- `GYM_BACKUP_URL`: conexão do Supabase Session pooler, com `sslmode=require`.
  O nome `GYM_DATABASE_URL` também é aceito para a conexão.
- `GYM_BACKUP_KEY`: chave Fernet de 32 bytes, codificada em base64 URL-safe.

Guarde uma cópia da chave fora do GitHub: perder a chave impede a restauração.
Nunca coloque a chave ou a conexão em issues, commits ou mensagens.

Execute o workflow manualmente e confira o artifact antes de considerar a rotina
ativa. A configuração dos arquivos, isoladamente, não comprova que houve backup.
O envio exige autorização do responsável pelos dados e a variável de repositório
`CLOUD_BACKUP_ENABLED=true`. Sem essa variável, nenhuma cópia é enviada.

Para executar localmente com as variáveis já configuradas no ambiente privado:

```sh
uv --directory backend run --group backup python -m gym_tracker.cloud_backup --docker
```

Para descriptografar em um arquivo novo:

```sh
uv --directory backend run --group backup python -m gym_tracker.cloud_backup --decrypt caminho.dump.fernet --output novo.dump
```

Primeiro restaure em um PostgreSQL 17 descartável e confira migrations, contagens
e login. Nenhum comando de backup sobrescreve ou restaura o banco de produção.
Ao restaurar no Supabase, reaplique `deployment/gym/private-api-boundary.sql` e
confira as permissões. O Data API deve continuar desativado.
