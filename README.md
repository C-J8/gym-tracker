# Academia

Aplicativo de treinos com fichas, histórico, agenda, grupos e funcionamento offline.
Frontend Next.js e API FastAPI; dados em PostgreSQL/Supabase.

Aplicativo publicado: <https://academia-piloto-h8ud.onrender.com/academia>.
O plano gratuito pode demorar para acordar após um período sem uso.

Este repositório contém somente a Academia. O Planner é mantido em
[C-J8/planejador-semanal](https://github.com/C-J8/planejador-semanal).

Durante um treino, **Editar treino atual** permite ajustar exercícios, ordem,
séries, descanso e observações. As séries já realizadas e seus números são
preservados; a ficha original não é alterada. A edição também pode ser guardada
offline e sincronizada depois.

No descanso, use **Ativar aviso do descanso** e permita notificações no celular.
O servidor envia um aviso ao final, inclusive com a tela bloqueada. É necessária
conexão para agendar e receber o aviso; com o app aberto, há também aviso visual e
som de apoio. Os dois nomes antigos de bíceps na máquina compartilham o histórico,
mantendo aparelhos, locais e bases de carga diferentes separados.

## Organização

- `src/modules/gym/`: interface, armazenamento offline e acesso à API.
- `src/app/`: rotas exclusivas da Academia.
- `backend/`: API, migrations, testes e ferramentas de importação.
- `deployment/gym/`: Docker e inicialização no Render.
- `.github/workflows/`: testes de cada alteração.
- `scripts/`: atalhos e backup criptografado somente local.

## Desenvolvimento

Use Node.js 22, Python 3.12 e uv. No Windows, prefira `npm.cmd`.

```sh
npm ci
npm run gym:install
npm run typecheck
npm run lint
npm test
npm run gym:test
npm run gym:lint
npm run gym:format:check
npm run test:browser
```

`test:browser` usa uma base SQLite sintética e Chrome; não acessa o banco pessoal.
No Linux, use `GYM_TEST_BROWSER` para informar o executável quando necessário.
Os testes de PostgreSQL usam um banco descartável e recusam servidores remotos.

O atalho `Abrir app.cmd` desta instalação abre a versão na nuvem, sem Docker.
Para uma instalação local nova, copie os exemplos `.env` somente quando os arquivos
ainda não existirem. O banco de desenvolvimento usa a porta 5436, em um projeto
Docker próprio; nunca use a conexão de produção para testes.

As dependências do dashboard antigo e do importador assistido por IA são opcionais
(`uv --directory backend sync --all-extras`). O Docker de produção instala somente
as dependências necessárias à API.

## Dados e publicação

Não versione `.env`, exportações do WhatsApp, históricos pessoais, dumps ou backups.
Eles permanecem privados. O histórico local anterior à separação foi preservado em
arquivos de recuperação, fora deste repositório.

As branches foram limpas dos dados pessoais anteriores. Referências antigas de
pull requests e caches podem preservar commits anteriores; sua remoção depende
da análise do suporte do GitHub. Consulte as
[limitações da limpeza de histórico](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository).

O Render deve acompanhar este repositório, branch `main`, com Dockerfile
`deployment/gym/Dockerfile`, plano Free e deploy manual. A conexão do banco fica
somente em `GYM_DATABASE_URL`, no painel privado do Render. Consulte
[hospedagem](deployment/gym/README.md) e [backup local](docs/local-backup.md).
