# Academia no Android e hospedagem

A Academia é um PWA: abre no navegador e pode ser instalada pelo Chrome do
Android, sem APK ou loja. O treino pode ser registrado offline após carregar
o app. A sincronização precisa de um servidor acessível: ele pode ser seu
computador quando estiver ligado ou uma hospedagem externa.

## Usar em casa sem mensalidade de hospedagem

Instale o Tailscale no Windows e no Android e entre com a mesma conta nos dois.
Abra **Sincronizar celular.cmd**, disponível na raiz do trabalho e neste
repositório. No primeiro uso, o Tailscale pode pedir a ativação do Serve/HTTPS
na conta; siga o link exibido pelo comando. O endereço privado do app aparece
no final. Abra esse endereço no Chrome do celular, entre na Academia e instale
pelo Perfil ou pelo menu do navegador.

O atalho inicia o Docker e o banco existente, prepara um backup antes do
primeiro uso e inicia a versão de produção na porta local 3002. O Tailscale
Serve fornece HTTPS e restringe o acesso aos dispositivos autorizados da sua
rede privada. O modo instalado bloqueia as páginas do Planner. Os treinos usam
o mesmo banco local da Academia; nenhuma cópia independente é criada na nuvem.
O login e a senha continuam sendo os da Academia, separados da conta Tailscale.

Para sincronizar ao voltar para casa, abra o atalho e reabra a Academia no
celular, com o Tailscale conectado, até confirmar que o treino foi salvo. O
app fechado não garante sincronização em segundo plano. Antes de sair para
treinar, abra o app conectado para renovar os dados; a sessão offline atual
continua limitada a até 24 horas. Criar fichas, excluir treinos e trocar senha exigem conexão
com o computador.

O serviço e o endereço retomam quando Docker e Tailscale voltam a executar.
O atalho também pode iniciar o contêiner que foi parado explicitamente. Para
administrar essa instalação pelo terminal:

```powershell
node scripts/gym-mobile.mjs status
node scripts/gym-mobile.mjs stop
node scripts/gym-mobile.mjs open
# Após alterar o código, recompila e substitui somente o contêiner da Academia:
node scripts/gym-mobile.mjs update
```

O comando `update` faz backup antes de substituir o serviço, mantém o banco
e recusa remover contêineres com volumes ou sem a identificação deste projeto.
Configurações preexistentes de outros serviços no Tailscale Serve são
preservadas; o comando recusa ocupar uma configuração em conflito. Não usa
Funnel público por padrão. As configurações locais ficam em `.planner`, ignorado pelo Git;
as credenciais do banco são passadas ao Docker pelo ambiente do processo.

Depois de publicar uma versão, os celulares conectados verificam atualizações
ao abrir ou voltar ao app e enquanto ele estiver visível. Uma versão nova exibe
**Atualizar app**. A recarga preserva os dados locais e espera que o treino ou a
edição termine. Em **Perfil → Atualizações**, compare a versão dos aparelhos ou
use **Verificar atualizações**. Não é preciso reinstalar nem limpar os dados do
navegador. Aparelhos que ainda usam a versão anterior a esse recurso precisam
fechar completamente o app e reabrir pelo endereço HTTPS para recebê-lo.

## Acesso sem Tailscale no celular

O comando `node scripts/gym-mobile.mjs public` publica o endereço da Academia
por Tailscale Funnel. Ele é uma ação explícita de publicação: a tela de login
passa a ser acessível pela internet. O login da Academia continua obrigatório
para fichas, treinos e histórico. O botão **Criar conta** permite cadastro com
nome, login e senha; cada pessoa começa com seus próprios dados vazios. O
preparo administrativo legado por chave continua desativado na hospedagem.
O Tailscale fica somente no computador; o celular usa o Chrome e instala o PWA
pelo menu do navegador ou pelo Perfil.

Funnel está disponível em todos os planos, inclusive no Personal gratuito, mas
continua em beta e tem limites de banda definidos pelo provedor. Consulte a
[documentação do Funnel](https://tailscale.com/docs/features/tailscale-funnel).
O computador, Docker e Tailscale precisam estar ligados para instalar,
autenticar e sincronizar. O treino offline segue os mesmos limites da sessão.

```powershell
# Verifica a configuração e as rotas sem publicar:
node scripts/gym-mobile.mjs check
# Publica somente a Academia na porta HTTPS 443:
node scripts/gym-mobile.mjs public
# Volta ao acesso restrito à rede privada:
node scripts/gym-mobile.mjs private
```

O atalho **Sincronizar celular.cmd** preserva o modo público ou privado em uso.
Depois de `stop`, o próximo `open` retoma o último modo salvo. O comando recusa
alterar configurações de outros serviços, hosts, portas ou caminhos. A ativação
inicial do Funnel pode exigir aprovação na página da conta Tailscale. Não
compartilhe uma conta da Academia entre pessoas; cada pessoa deve criar seu
próprio acesso no formulário.

## Piloto gratuito: Supabase e Render

O `render.yaml` na raiz configura **um serviço web Free**, usando o mesmo
contêiner de produção (Next.js e FastAPI). O banco fica em um projeto Supabase
Free independente. O piloto começa vazio, com contas e treinos de teste; o
banco pessoal e o endereço atual continuam sendo a instalação em uso até a
validação e a transferência do histórico.

1. No Supabase, crie um projeto **Free** exclusivo do piloto e guarde a senha
   do banco. O app mantém seu login atual; não usa Supabase Auth.
2. Antes da primeira publicação, abra a integração **Data API** no painel
   Supabase e desative **Enable Data API**. As tabelas são criadas por Alembic
   e sua proteção entre contas é feita pela API Python; não devem ser expostas
   também pelos endpoints automáticos do Supabase. Veja a
   [orientação oficial](https://supabase.com/docs/guides/api/securing-your-api#disable-the-data-api).
3. Em **Connect → Session pooler**, copie a URI PostgreSQL, usando a porta
   **5432** e acrescentando `sslmode=require`. Copie o host exato do painel e
   codifique caracteres reservados da senha na URI. Não use Transaction pooler
   (6543) com a configuração atual. O
   [Session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres)
   oferece IPv4 sem contratar o adicional de IP do banco.
4. No Render, crie um **Blueprint** a partir da branch do repositório que
   contém a versão validada do app e o `render.yaml`. Confirme **Free** antes
   de publicar. Não crie um banco Render nem adicione disco persistente.
5. Preencha **GYM_DATABASE_URL** somente no campo privado de ambiente do
   Render, com a URI do passo 3. Não cole credenciais na conversa, no Git ou
   em uma variável `NEXT_PUBLIC_*`. A inicialização lê automaticamente
   `RENDER_EXTERNAL_URL` e `PORT`; não é preciso comprar domínio. Um domínio
   próprio futuro pode ser definido em `GYM_PUBLIC_ORIGIN`.
6. A primeira execução aplica as migrations e prepara o catálogo, sem criar
   senha padrão. Abra `https://<servico>.onrender.com/academia`, crie uma conta
   de teste e valide login, ficha, treino, histórico e isolamento entre contas.
   Verifique também que `/api/academia/health` responde e que a Data API do
   Supabase não disponibiliza as tabelas do app.
7. Só depois de validar o piloto, prepare o backup e a transferência das
   contas e do histórico para o banco novo. Uma troca de endereço muda o
   armazenamento local do PWA: conclua a sincronização de todos os rascunhos
   nos celulares antes da troca. Não mantenha dois históricos recebendo novos
   registros depois da migração.

O Render Free tem **512 MB e 0,1 CPU**, suspende após 15 minutos sem tráfego e
pode levar aproximadamente um minuto para voltar a responder. Não há chamada
periódica para impedir a suspensão. O Supabase Free também pode pausar após
inatividade e não inclui backups automáticos. Consulte os limites atuais do
[Render](https://render.com/docs/free) e do
[Supabase](https://supabase.com/pricing) antes de depender do piloto diariamente.
Não há atualização automática para plano pago nesta configuração.

Os deploys automáticos estão desativados: publique manualmente uma versão
validada, com backup do banco antes de alterações de schema. Não versione
exportações do WhatsApp, `.env`, dumps ou arquivos de configuração privados.
O GitHub é público; revise os arquivos enviados antes de disponibilizar a
branch ao Render.

Para simular localmente o limite de recursos, sem usar o banco pessoal:

```powershell
docker build -f deployment/gym/Dockerfile -t academia-mobile:render-pilot .
$env:GYM_TEST_IMAGE = 'academia-mobile:render-pilot'
node scripts/test-gym-browser.mjs --render-free
```

O teste usa o PostgreSQL descartável da porta 5435, contas sintéticas, limite
de 512 MiB sem swap e 0,1 CPU. Executa os fluxos do teste de produção, verifica
a origem fornecida pelo Render e grava o pico de memória e os eventos de OOM
em `local_backups/app-qa/<timestamp>/render-free-resources.json`. O resultado
local não mede a latência de rede ou o tempo de suspensão real dos provedores.

## Alternativa paga: Railway

O projeto está preparado para Railway com um serviço Docker (Next.js e API
Python juntos) e um PostgreSQL exclusivo da Academia. O endereço HTTPS gerado
pelo provedor dispensa comprar domínio. O plano Hobby parte de US$ 5/mês,
com cobrança adicional conforme consumo; confira a
[tabela do provedor](https://docs.railway.com/pricing/plans) antes de contratar.
Configure alertas e o limite de uso disponíveis na conta. Um limite atingido
pode interromper o serviço.

1. Conecte a conta Railway e selecione o repositório `planejador-semanal`.
   A configuração `railway.json` usa `deployment/gym/Dockerfile` e verifica
   `/api/academia/health`.
2. Crie um PostgreSQL exclusivo e configure `GYM_DATABASE_URL` no painel
   privado, usando a conexão interna. Não use o banco do Planner.
3. Gere o domínio público. Configure `GYM_PUBLIC_ORIGIN` com essa origem HTTPS,
   sem caminho ou barra final. Alternativamente, a inicialização usa
   `RAILWAY_PUBLIC_DOMAIN` fornecido pelo provedor.
4. Antes do primeiro uso, transfira o banco existente da Academia para o banco
   novo e vazio. Faça backup local, preserve contas, identificadores e histórico
   e compare as contagens depois da restauração. Não exporte o Planner. Nunca
   envie dump, `.env`, senha ou conversas para Git ou para a imagem Docker.
   Com o banco local preservado, a migração pode ser revertida sem perda local.
5. Valide login, fichas, histórico e um treino de teste. A inicialização aplica
   migrations e atualiza o catálogo; não cria conta ou senha padrão. Uma
   instalação vazia permite criar uma conta nova pelo formulário. O histórico
   migrado deve continuar associado à conta original, provisionada por
   administração quando necessário.
6. Antes de atualizações futuras, faça backup do banco hospedado. Não recrie
   o banco em cada publicação. Evite registrar novos treinos no banco local
   depois da migração: ele e a nuvem são instalações independentes.

O modo hospedado bloqueia as rotas do Planner e de administração legada. Só a
interface da Academia, seus arquivos públicos e a API autenticada são expostos.
A API Python escuta apenas dentro do contêiner. A configuração inicial por
chave fica desativada e os cookies usam HTTPS e HttpOnly.

## Instalar e usar sem internet

1. Abra o endereço HTTPS publicado no Chrome do Android e entre na conta.
2. Em **Perfil**, use **Instalar app** quando disponível. Também pode usar o menu
   do Chrome e **Instalar aplicativo** ou **Adicionar à tela inicial**.
3. Abra online primeiro para preparar a interface, fichas e histórico. Depois,
   é possível iniciar uma ficha já carregada, registrar séries e deixar a
   conclusão pendente sem conexão. Ao reabrir online, o app sincroniza com o
   mesmo identificador, evitando duplicar o treino e preservando o horário real.

A cópia local é vinculada à conta e vale até o vencimento da sessão, por no
máximo 24 horas. Sair da conta ou alterar a senha remove seu acesso offline
nesse navegador. Um rascunho pendente continua separado por pessoa e pode ser
recuperado ao entrar na mesma conta. Se houver alterações incompatíveis feitas
em outro aparelho, o app pede resolver o conflito antes de gravar.

Os dados locais ficam no armazenamento do navegador; não há sincronização em
segundo plano garantida com o app fechado. Reabra com internet e aguarde a
confirmação de conclusão antes de limpar os dados do navegador ou desinstalar.
Ações como criar fichas e alterar a senha precisam de conexão.

O endereço `127.0.0.1` do computador serve para desenvolvimento local. Ele não é
o endereço de instalação no celular.

## Validar antes de publicar

```powershell
docker build -f deployment/gym/Dockerfile -t academia-mobile:pilot .
node scripts/test-gym-browser.mjs --production
npm.cmd run typecheck
npm.cmd run test:unit
npm.cmd run test:integration
```

O teste de produção usa Chrome headless, a imagem local e um banco novo com
nome `gym_browser_<timestamp>_test` no PostgreSQL descartável da porta 5435.
Exercita recarga totalmente offline, início e conclusão pendentes,
sincronização, privacidade entre contas e bloqueio das rotas locais. Não usa o
banco pessoal da porta 5434. `GYM_ALLOW_LOCAL_HTTP=true` é exclusivo desse
teste em loopback; não configure essa opção na hospedagem.

O build usa npm 11.16.0 para ler o lockfile produzido pelo ambiente local.
Dependências de desenvolvimento não integram o servidor standalone; avisos
de auditoria devem ser avaliados no contexto de build e execução, sem
atualizações forçadas que quebrem o Prisma.
