> Referência histórica anterior à separação. Para uso atual, consulte o README da Academia.

# Base do aplicativo

O domínio da Academia aceita sessões registradas diretamente, sem criar mensagens
ou importações fictícias. A migração `0005` adiciona sessões, fichas e contas;
o histórico importado mantém seus IDs, séries e resultados de revisão.

## Instalação local

Use um checkout do repositório unificado como pasta de trabalho. O Planner fica
na raiz e a Academia em `backend`. Os dois `.env` continuam separados.
`GYM_TRACKER_PATH=./backend` conecta os atalhos às duas aplicações.
Exporte backups antes de migrar um banco existente. Não altere o nome do projeto
Compose nem do volume PostgreSQL ao trocar de pasta.

Os exports e backups podem continuar em seus caminhos anteriores; configure
`GYM_IMPORT_FILE` e `GYM_BACKUP_DIRECTORY` com caminhos absolutos nesse caso.
Eles não devem ser enviados ao Git. Execute:

```powershell
npm.cmd ci
npm.cmd run gym:install
cd backend
.venv\Scripts\python.exe -m gym_tracker.backup
.venv\Scripts\python.exe -m alembic upgrade head
.venv\Scripts\python.exe -m alembic check
```

O parser permanece na `3.0.2`. Ao atualizar a versão ou receber outro export,
a importação normal reaproveita resultados aceitos e rejeições humanas.
Somente mensagens novas passam a gerar séries novas. A chamada administrativa
`import_whatsapp_file(..., reprocess_existing=True)` permite reavaliar resultados
automáticos numa nova versão; decisões humanas continuam preservadas.
Uma revisão humana explícita é o caminho para corrigir uma decisão já confirmada.

`services/history_corrections.py` permite corrigir a data de um treino importado
ou reunir mensagens confirmadas como partes da mesma sessão. A operação exige
backup e transação controlada pelo chamador, mantém IDs, cargas, repetições e
mensagens originais e registra a decisão em revisões aceitas. Os resultados
ficam marcados como manuais para que o reprocessamento preserve a correção.
Quando a migração antiga não guardou a extração JSON, a revisão usa as séries
já armazenadas. Registros de pessoas ou datas diferentes e exercícios
sobrepostos não são reunidos automaticamente.

## Sessões e fichas

`services/workouts.py` concentra as operações de fichas e sessões. Uma ficha
tem proprietário, revisão e exercícios ordenados com séries alvo e descanso.
Iniciar um treino copia a ficha; as séries alvo não contam como séries realizadas.
Editar a ficha posteriormente não modifica o treino iniciado ou concluído.

O ID enviado ao iniciar o treino permite repetir a requisição sem duplicação.
Salvar exige a revisão atual, evitando que um aparelho sobrescreva uma alteração
mais recente. Séries existentes mantêm seus IDs ao editar carga e repetições.
O estado pode ser rascunho, em andamento, concluído ou cancelado; o fluxo inicial
da API começa em andamento. Apenas sessões concluídas entram nas análises.
Concluir novamente é uma operação idempotente; cancelar não gera presença.
Publicar um check-in continua sendo uma escolha separada da conclusão do treino.
Os desafios usam os treinos válidos conforme as regras de participação e compartilhamento.

Nos detalhes de um treino concluído, **Excluir treino** pede confirmação e
remove a sessão do histórico, dos gráficos e dos contadores. A exclusão exige
conexão, autenticação do proprietário e a revisão atual. A migração `0007`
adiciona a marca de exclusão sem apagar mensagens ou séries. O ID fica reservado
para impedir que reenvios offline restaurem a sessão. Em imports, as mensagens
que compunham o treino ficam com uma rejeição humana preservada no próximo
reprocessamento. Isso também vale para mensagens reunidas numa única sessão.

Treinos importados continuam ligados aos resultados ativos de parsing e são
corrigidos pelo fluxo de revisão. `services/imported_workouts.py` é usado tanto
pelo importador quanto pela revisão, sem dependência da orquestração do WhatsApp.
Os horários antigos desconhecidos permanecem nulos.

## Análises

As consultas mantêm os IDs de sessão e variante, a base da carga e o local.
Últimos treinos seleciona cinco sessões do músculo, inclusive sessões distintas
no mesmo dia. Os gráficos preservam as cores por série e as lacunas de séries
ausentes. Variantes diferentes não são fundidas pelo nome ou equipamento.
Dias ativos e quantidade de sessões são medidas separadas.

## API e contas

Execute a API local a partir de `backend`:

```powershell
.venv\Scripts\python.exe -m uvicorn gym_tracker.api:create_app --factory --host 127.0.0.1 --port 8001
```

O contrato navegável fica em `http://127.0.0.1:8001/docs`. O administrador cria
o acesso para um usuário existente; a senha é solicitada de forma oculta:

```powershell
.venv\Scripts\python.exe -m gym_tracker.accounts --user-id UUID-DA-PESSOA --login nome
```

**Criar conta** está disponível no login pelo endpoint `POST /auth/register`.
O formulário solicita nome, login e senha com confirmação; a senha exige pelo
menos oito caracteres. Cada cadastro cria uma pessoa independente, sem associar
um nome ou login ao histórico de outra pessoa. A resposta autentica a nova conta
para começar com fichas e treinos vazios. Logins são únicos, sem diferenciar
maiúsculas e minúsculas; falhas e duplicações não deixam pessoas sem acesso no
banco. O servidor limita tentativas de cadastro para proteger o serviço local.
O login `POST /auth/login` entrega um token válido por 24 horas. O banco guarda
apenas seu hash; `POST /auth/logout` revoga o token. Senhas têm hash com sal
individual. Cinco falhas bloqueiam temporariamente o login por cinco minutos.
Nenhuma conta real ou senha padrão é criada pela migração.

| Operação                           | Rota                                                         |
| ---------------------------------- | ------------------------------------------------------------ |
| Pessoa autenticada                 | `GET /me`                                                    |
| Criar conta independente           | `POST /auth/register`                                        |
| Variantes disponíveis              | `GET /catalog`                                               |
| Consultar e salvar fichas          | `GET /routines`, `PUT /routines/{id}`                        |
| Iniciar, consultar e salvar sessão | `POST /workouts`, `GET /workouts/{id}`, `PUT /workouts/{id}` |
| Concluir ou cancelar               | `POST /workouts/{id}/complete`, `POST /workouts/{id}/cancel` |
| Excluir treino concluído           | `DELETE /workouts/{id}` com `{ "revision": n }`              |
| Séries concluídas para análise     | `GET /history`                                               |

As rotas exigem `Authorization: Bearer TOKEN`, exceto o login e a documentação.
O proprietário sempre vem do token: informar `user_id` no corpo é rejeitado.
Fichas e treinos de outra pessoa retornam 404. O catálogo comum não contém
conversas ou aliases pessoais. As respostas privadas não devem ser armazenadas
em caches compartilhados.

## Interface local

As telas responsivas estão em `/academia`: acesso, início, criação e edição de
fichas, treino ao vivo, descanso, histórico e últimos cinco treinos por músculo.
O catálogo comum oferece 97 opções de exercício/aparelho, além das variantes
históricas disponíveis à pessoa. A migração `0006` preserva os registros antigos
e adiciona o tipo de registro das variantes. Prancha e cardio guardam tempo e,
quando aplicável, distância em `workouts.content`; não geram séries fictícias de
carga/repetições nas análises de força. A ficha aceita carga alvo em branco;
a série de força realizada exige carga válida, ou zero para peso corporal.

Quando uma mensagem importada inclui cardio revisado manualmente, o tempo
complementar fica em `workouts.content`. O histórico combina essas atividades
com as séries originais ligadas ao parsing; não cria carga ou repetições para
representar minutos. Se o aparelho não foi informado, o registro mantém essa
ausência, sem escolher uma modalidade por suposição.

Os cartões do início abrem seus destinos: **Dias de treino** lista as sessões
agrupadas por data, **Sessões concluídas** abre o histórico e **Fichas** abre os
treinos salvos. Duas sessões concluídas no mesmo dia continuam contando como um
dia ativo. Os detalhes de cada sessão podem ser abertos na lista por data.

Na interface, os nomes **Tríceps unilateral · Cabo** e **Cabo/polia** são tratados
como uma única escolha **Cabo/polia**, inclusive nos gráficos. Os identificadores
armazenados continuam válidos para fichas, treinos antigos e rascunhos offline.
Locais, bases de carga e aparelhos diferentes continuam separados.
Os grupos legados **Ombro** e **Ombros** aparecem juntos em **Ombros**, incluindo
**Desenvolvimento · Máquina** e **Desenvolvimento · Halter**.

Use **Abrir app.cmd** ou `npm.cmd run app:open`. O iniciador mantém uma instância
local do Next.js em `http://127.0.0.1:3001/academia` e a API na porta 8001, com
processos e compilação separados do Planner. `npm.cmd run app:stop` encerra apenas
essa instância. `GYM_APP_PORT` e `GYM_API_PORT` alteram as portas. O monitor do
WhatsApp e o dashboard continuam sob o supervisor anterior do Planner; o
dashboard pode ser acessado em `/academia/administracao` quando estiver aberto.

Após instalar as dependências e configurar os dois bancos, faça backup e prepare
o catálogo antes do primeiro uso:

```powershell
cd backend
.venv\Scripts\python.exe -m gym_tracker.backup
.venv\Scripts\python.exe -m gym_tracker.app_setup
cd ../..
npm.cmd run app:open
```

O primeiro acesso permite criar login e senha somente quando não existe nenhuma
conta e a pessoa está definida por `GYM_TRACKER_USER_ID` ou há uma única pessoa
no banco. Uma chave aleatória compartilhada apenas entre os processos locais
autoriza esse preparo; ela não é enviada ao navegador ou salva no repositório.
O preparo inicial legado é desativado após criar a conta. Novos usuários podem
criar seu próprio acesso pelo formulário de cadastro. O proxy mantém o token em cookie
HttpOnly, SameSite=Strict, verifica a origem das alterações e não usa cache
compartilhado. O Planner permanece local e sem autenticação própria.

**Senhas:** o mínimo é de 8 caracteres. `Perfil → Alterar senha` exige a senha atual e confirmação da nova
senha na tela. A troca encerra todas as sessões da pessoa; uma tentativa com
senha atual errada mantém o acesso existente e segue o bloqueio temporário após
cinco falhas. O login permite mostrar a senha para conferir a digitação.

Em **Esqueci minha senha**, a recuperação local orienta abrir
**Recuperar senha.cmd** na pasta do projeto, ou executar `npm.cmd run app:password`.
O programa solicita a nova senha sem exibi-la e pede confirmação. Se existir
mais de uma conta, exige a seleção do login. Ele limpa o bloqueio temporário e
revoga os acessos antigos; treinos, fichas e a identidade da pessoa permanecem.
Não existe redefinição pública por login ou por e-mail nesta versão local.
O mesmo comando administrativo pode ser chamado diretamente na pasta da Academia:
`.venv\Scripts\python.exe -m gym_tracker.accounts --reset-password --login nome`.
Senhas nunca são passadas por argumentos, gravadas em arquivos ou impressas.

O treino em andamento e o rascunho de ficha são guardados neste navegador por
pessoa. Somente séries marcadas como realizadas são enviadas ao servidor.
Cada exercício mostra as séries da última sessão concluída com a mesma variante,
aparelho, local e base de carga, usando também o histórico disponível offline.
**Usar nas séries pendentes** copia apenas os valores dos mesmos números de série:
não marca séries como realizadas e mantém os valores das que já foram feitas.
Os números das séries são estáveis mesmo quando a segunda é feita antes da
primeira. Reenvios usam o mesmo ID; uma resposta perdida é conciliada com o
servidor antes de repetir a gravação. O descanso usa o instante de término.
Conflitos não sobrescrevem a outra versão: o usuário pode carregar o servidor,
mantendo uma cópia local anterior. A conclusão aguarda a sincronização.

**Início → Ver sincronização** e **Perfil → Sincronização** mostram o horário da
última confirmação do servidor neste aparelho, o treino pendente e os rascunhos
de fichas e correções que ainda precisam ser salvos. Um treino com início,
séries e conclusão pendentes conta como um único treino. Abrir um formulário
vazio ou um registro sem alterações não cria uma pendência. Cópias anteriores
de conflitos permanecem preservadas e ficam fora dessa contagem.
**Sincronizar agora** atualiza os dados e reenvia somente o treino pendente;
rascunhos de fichas e correções são abertos pelos botões para continuar e
exigem salvar no formulário. O horário não avança quando a conexão falha ou
o treino continua pendente. Voltar ao app e recuperar a conexão tenta retomar
o envio; enquanto visível, o app também tenta novamente a cada 30 segundos se
há desconexão ou treino pendente. Conflitos aguardam revisão explícita.

O histórico mostra até 200 sessões visíveis, separa variantes e não expõe versões
inativas dos imports. As metas da ficha ficam separadas dos valores realizados.
Em **Histórico → registro → Editar registro**, é possível corrigir a data, nome,
observações, exercícios e séries concluídas. O salvamento exige conexão e revisão
atual; uma mudança em outro aparelho preserva o rascunho e exige carregar o
registro do servidor. Falhas de conexão mantêm o rascunho por conta e registro.
A ficha original, seus alvos e os horários da sessão permanecem preservados.
Correções de importados ficam registradas como revisões humanas, preservando as
mensagens originais e impedindo que uma nova importação desfaça as alterações.
Tempo e cardio seguem sem séries fictícias de carga e repetições.
O teste `node scripts/test-gym-browser.mjs` usa SQLite descartável e duas contas
sintéticas, com queda de conexão, recarga, conflito, cancelamento e isolamento.
No Windows usa Chrome; `GYM_TEST_BROWSER` permite indicar outro executável Chromium.

## Agenda, grupos, eventos e acompanhamento

**Agenda** mostra a semana de segunda a domingo, com um planejamento por dia:
ficha existente, cardio ou descanso. A data no editor permite reagendar para
outra semana; um dia ocupado exige escolher outra data ou editar seu planejamento.
Cada pessoa tem sua própria agenda. Alterações usam revisão para evitar que um
celular sobrescreva o outro. Remover um planejamento mantém os treinos registrados.

O resumo conta dias planejados com treino e cardio, sem incluir descanso.
A conclusão exige uma sessão concluída na data e na ficha escolhidas; cardio
reservado sem ficha exige cardio realizado, não apenas uma série por tempo.
Sessões canceladas, excluídas e imports inativos não concluem o planejamento.
Treinos feitos fora da ficha aparecem como realizados, sem concluir outra ficha.
**Iniciar treino de hoje** usa a ficha e a data real de hoje. Para antecipar ou
adiar, altere a data planejada. O treino usa os mesmos rascunhos e envio offline.

As últimas oito semanas carregadas ficam disponíveis no cache privado da conta.
Planejamentos editados sem conexão ficam em rascunhos e aparecem em
**Sincronização → Continuar planejamento**; a gravação na agenda exige conexão.
**Treino → ficha → Duplicar** abre uma cópia para revisar nome, exercícios,
séries alvo, cargas, tempo, distância, descanso e observações antes de salvar.
A cópia recebe identidade própria e não altera a ficha original nem os treinos
que já a usaram. Seu rascunho fica separado dos rascunhos de criação e edição.

**Agenda → Copiar semana** usa a semana aberta como origem. A pessoa escolhe uma
semana de destino e revisa os sete dias, mantendo os mesmos dias da semana.
Dias ocupados começam em **Manter existente**; substituir exige escolha explícita.
Dias sem planejamento na origem não removem o que já existe no destino. A cópia
leva fichas, reservas de cardio, descanso e observações, usando as fichas existentes.
Treinos registrados e conclusões não são copiados.

A confirmação é atômica e exige as revisões de origem e destino da prévia.
Se algo mudou em outro aparelho, **Atualizar prévia** permite rever as escolhas.
Falhas não deixam parte da semana copiada. A migração `0011` guarda comprovantes
por operação e conta: repetir uma confirmação já aceita não duplica dias nem
sobrescreve alterações posteriores. Uma resposta perdida mantém a tentativa no
aparelho e em **Sincronização → Continuar cópia** até confirmação no formulário.
A cópia exige conexão e não é reenviada pelo botão geral de sincronização.

**Início ou Perfil → Meus grupos** lista somente os grupos dos quais a pessoa faz
parte. É possível criar um grupo privado com nome e descrição e entrar com link
ou código. Quem criou o grupo gera convites válidos por sete dias; gerar outro
invalida o anterior. Um convite aberto antes do login é mantido após a autenticação
ou cadastro, mas só entra no grupo após confirmação no formulário.

Em **Histórico → registro → Compartilhar no grupo** ou **grupo → Compartilhar
treino**, a pessoa escolhe um treino concluído e salvo e uma mensagem opcional.
A prévia e o feed compartilham apenas nome, data e mensagem: cargas, séries,
observações e fichas continuam privadas. Não há publicação automática nem acesso
ao histórico de outros membros. Há um check-in por treino e grupo; a consistência
da semana conta datas distintas dos treinos compartilhados, sem repetir dias.
O feed mostra até cinquenta publicações, mas a contagem semanal usa todos os
check-ins válidos. Exclusões e correções do histórico refletem no grupo.

A pessoa pode remover seus check-ins; quem criou o grupo também pode moderá-los.
Sair remove os próprios check-ins daquele grupo, preservando o histórico pessoal.
Quem criou o grupo pode encerrá-lo para todos e invalidar o convite. Todas essas
operações exigem participação ativa no grupo e são serializadas por grupo no banco.
Grupos e publicações exigem conexão e não são guardados no cache offline.
**Início, Agenda ou Perfil → Meus eventos e desafios** permite criar eventos
individuais; **grupo → Eventos e desafios do grupo** mostra os eventos da turma.
Quem criou o grupo organiza seus eventos. Nome, descrição, período de até 366 dias
e tema (PR, leve, cardio ou personalizado) são editáveis com revisão e exclusão
sem alterar treinos ou check-ins. O período usa datas inclusivas de São Paulo.
Os rascunhos ficam por pessoa e formulário no aparelho, aparecem em
**Sincronização → Continuar evento** e nunca são publicados pelo botão de sincronizar.
Salvar e consultar eventos exige conexão; um rascunho de edição de evento existente
é retomado após carregar seu registro do servidor.

A meta é opcional: dias de treino ou minutos de cardio no período. Eventos
individuais usam os próprios treinos concluídos; grupos usam somente os check-ins
do grupo, de participantes que escolheram entrar no evento e ainda são membros.
Não há pontuação por série ou por edição. Dias são distintos; cardio usa apenas
tempo efetivamente registrado em variantes de cardio, sem contar prancha ou
outras séries por tempo. No tema cardio, uma meta de dias exige cardio realizado.
O ranking compartilha a posição em empates e é recalculado com correções,
exclusões e remoções de check-in. Sair do grupo também sai de seus eventos;
retornar ao grupo exige escolher participar dos desafios novamente.
Não é possível entrar em um evento encerrado. O tema PR organiza a semana;
ele não inventa uma pontuação por recordes nem publica cargas no grupo.

**Histórico → Recordes pessoais** mostra maior carga com suas repetições e maior
número de repetições com sua carga, calculados de séries de força realmente
concluídas. Aparelho, local e base de carga permanecem separados; a única união
de equipamentos legados é Cabo/Cabo-polia no tríceps unilateral. Sessões excluídas,
canceladas, em andamento e séries de parses inativos não geram recordes. Cada
marca abre o treino de origem, inclusive quando ele não está nos últimos 200
registros carregados. Não há estimativa de repetição máxima.

O Início mostra o próximo treino planejado entre as semanas carregadas, a meta
semanal de dias concluídos e os cinco check-ins mais recentes recebidos dos grupos.
O feed mantém a mesma privacidade dos grupos e é consultado com conexão, sem
armazenar publicações sociais no cache offline. **Perfil → Editar perfil e
preferências** permite alterar o nome, escolher de um a sete dias na meta semanal
e ocultar o nome dos treinos nos check-ins, inclusive os já publicados. Nesse
caso o grupo vê “Treino concluído”; data e mensagem continuam visíveis. Cargas,
séries e observações permanecem privadas. Alterações concorrentes no perfil
exigem carregar a versão do servidor antes de salvar novamente.

O PWA de produção já guarda a interface e os
dados da conta para abrir sem rede após fechar o navegador. Iniciar uma ficha
carregada e concluir um treino offline deixam operações pendentes, enviadas ao
reabrir com conexão e autenticação válidas. O acesso offline dura até o
vencimento da sessão, por no máximo 24 horas. A API mantém os treinos privados.
Quando o servidor está parado e o endereço público devolve uma resposta vazia
ou de indisponibilidade, o app também tenta abrir os dados offline válidos.
Sem dados disponíveis, mostra uma mensagem de conexão e permite tentar novamente.

Cada compilação de produção recebe uma versão própria. O app verifica novas
versões ao abrir, voltar ao primeiro plano, reconectar e a cada minuto enquanto
está visível. Quando há mudança, mostra **Atualizar app**; a atualização recarrega
a interface sem limpar os treinos locais ou a conta. Esse botão fica bloqueado
durante um treino, edição de ficha ou alteração de acesso. **Perfil → Atualizações**
mostra a versão do aparelho e permite verificar manualmente. O arquivo público
de versão não contém dados pessoais e nunca usa cache.

O piloto no Android pode usar o computador como servidor pelo Tailscale Serve,
sem mensalidade de hospedagem. **Sincronizar celular.cmd** inicia a versão
instalável com HTTPS privado e o mesmo banco da Academia. Veja o
[guia de Android e hospedagem](../deployment/gym/README.md) para instalar,
sincronizar ao chegar em casa e atualizar o serviço. A instalação e o teste
final no aparelho exigem abrir o endereço no Chrome do Android.

O Planner e o Streamlit continuam aplicações locais de manutenção e consulta.
O Planner ainda tem um único conjunto de atividades, sem propriedade por pessoa:
seu acesso não deve ser aberto ao grupo como parte da API da Academia.
Antes de disponibilizá-lo aos amigos, é preciso adicionar proprietário em suas
tabelas e exigir autenticação em consultas e ações, além das telas correspondentes.

## Validação

Os testes cobrem login, revogação e expiração, acesso entre duas pessoas, IDs
reenviados, conflitos de revisão, conclusão repetida, cancelamento, fichas
independentes das sessões, duas sessões no mesmo dia e variantes separadas.
As migrações e regressões são verificadas em SQLite e PostgreSQL. Uma cópia
restaurada do banco pessoal permite ensaiar a atualização e comparar o histórico
antes da troca de instalação; esses relatórios permanecem privados.
