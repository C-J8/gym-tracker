# Academia publicada e instalação no celular

O app está em <https://academia-piloto-h8ud.onrender.com/academia>, com API e
interface no Render Free e banco exclusivo no Supabase Free. O computador,
Docker e Tailscale podem ficar desligados durante o uso da versão publicada.

O serviço gratuito pode suspender quando fica sem uso; a primeira abertura
depois disso demora mais. O app não envia chamadas periódicas para mantê-lo acordado.

## Configuração da hospedagem

- Repositório: `C-J8/gym-tracker`; branch: `main`.
- Runtime: **Docker**; Dockerfile: `deployment/gym/Dockerfile`; contexto: `.`.
- Plano: **Free**; publicação manual; sem disco persistente ou banco Render.
- Health check: `/api/academia/health`.
- `GYM_DATABASE_URL`: somente no Environment privado do Render.

Para alterar a origem de um serviço existente, edite **Settings → Build → Source**
no painel. Confira branch, Docker e caminho do Dockerfile ao trocar o repositório.
Preserve o serviço e suas variáveis para manter o endereço. O Blueprint antigo
da migração está pausado; não o sincronize com a origem anterior.

No Supabase, mantenha **Data API desativada**. O app usa autenticação própria na
API Python; não usa Supabase Auth nem acesso direto do navegador às tabelas.
As permissões adicionais estão em `private-api-boundary.sql`. A conexão usa
**Connect → Session pooler**, porta **5432**, com `sslmode=require` e senha
codificada na URI. Consulte [conexões PostgreSQL](https://supabase.com/docs/guides/database/connecting-to-postgres)
e [proteção da API](https://supabase.com/docs/guides/api/securing-your-api).

Os dados já foram migrados. O banco local antigo foi preservado para consulta;
os novos treinos devem ser registrados na versão publicada.

## Publicar uma atualização

1. Execute as verificações e confira o CI do commit enviado à branch `main`.
2. Faça uma [cópia local do banco](../../docs/local-backup.md).
3. No serviço existente, use **Manual Deploy → Deploy latest commit**.
4. Aguarde **Live** e confira a página, `/api/academia/health`, `/academia/version.json`,
   login e histórico.

O contêiner aplica migrations ao iniciar e prepara o catálogo. Não recria o banco
nem contas em cada deploy. A API Python escuta somente dentro do contêiner;
cookies de sessão usam HTTPS e HttpOnly. Rotas do Planner não integram o app.

Código no GitHub não contém os dados do banco. Os backups são criptografados e
guardados somente no computador, conforme a rotina documentada.

## Usar e atualizar no Android

Abra o endereço publicado no Chrome, entre na conta e use **Perfil → Instalar app**
ou **Instalar aplicativo** no menu do navegador. O atalho **Sincronizar celular.cmd**
desta instalação também abre o endereço na nuvem.

Os aparelhos verificam novas versões ao abrir ou voltar ao app. O aviso **Atualizar
app** espera o treino ou a edição terminar antes de recarregar. Em **Perfil →
Atualizações**, compare versões ou use **Verificar atualizações**. Não é preciso
reinstalar nem limpar os dados do navegador.

Abra online antes de treinar para carregar fichas e histórico. É possível registrar
séries e concluir um treino offline dentro da validade da sessão, limitada a 24
horas. Depois, reabra com internet e aguarde a confirmação da sincronização antes
de sair da conta, limpar dados ou desinstalar. O app fechado não garante envio em
segundo plano. Criar fichas e alterar senha exigem conexão.

## Validar uma versão de produção localmente

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd run gym:test
docker build -f deployment/gym/Dockerfile -t academia-mobile:separated .
node scripts/test-gym-browser.mjs --render-free
```

O teste cria dados sintéticos e um banco `gym_browser_*_test` no PostgreSQL
descartável da porta 5435. A opção `--render-free` testa também os limites de
0,1 CPU e 512 MiB. Não usa o banco pessoal nem o Supabase. A exceção
`GYM_ALLOW_LOCAL_HTTP=true` pertence somente aos testes locais.

Os scripts `gym-mobile.mjs` preservam suporte a uma instalação local configurada
separadamente. Não são necessários para usar ou atualizar a instalação na nuvem.
