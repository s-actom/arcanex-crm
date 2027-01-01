# Changelog — Arcanex CRM

All notable changes to Arcanex CRM are documented here.

The format follows Keep a Changelog and the project uses Semantic Versioning.
The public release line starts at `1.0.0`.

## [Unreleased]

### Changed

- **Orders (AI agent):** in customer conversations, `crm_list_contact_orders` now requires the channel-verified phone number of the conversation to match the per-organization HMAC phone mark (`orders.buyer_phone_mark`) recorded from the order itself (Yampi, Nuvemshop, Loja Integrada), within the last 180 days (inclusive), excluding Shopify orders and phones shared across multiple distinct buyers in the same store. Orders created before this migration have no mark and are no longer surfaced automatically by the agent, which hands off to the team (who keep full access); verify in Admin › System that WhatsApp deliveries are signed (and NOWEB is active on WAHA).

### Planned

- Complete English operator/developer documentation.
- GDPR gap analysis, consent gate, retention configuration and DSAR regression tests.
- International onboarding for currency, locale, time zone, phone country and tax identifiers.
- Signed/pinned distribution and encrypted backup option.

## [1.4.0] — 2026-12-31

### Added

- **Nederlands (`nl`)** is available for the CRM, its public screens, system messages, and the installer. Browsers set to Dutch in Belgium or the Netherlands use the same catalog.
- Dutch dates, time and number formats follow the interface language. The company keeps its configured currency, country and time zone. Customer-facing messages follow the recipient's language settings when available.
- New Dutch organizations start with Dutch sales stages. Existing organizations can choose Nederlands in their settings, while each team member can set their own interface language.

Existing installations apply the locale schema migration before serving Dutch. The self-host update applies it through the current baseline.

### Changed

- External database: in customer conversations the assistant reads the customer's own rows and only the tables and recipes marked as public. Nothing is public until it is marked, on the connection screen, after viewing the sample.
- External database: the customer is identified only from a signed channel delivery. Someone who reaches WhatsApp with a LID is identified by the phone number in that delivery (NOWEB engine); without a number, or when earlier deliveries tie that number or that LID to someone else, only what is public is read. A contact record with more than one phone reads only what is public.
- External database: the customer column is matched by phone, with an optional country for numbers stored without the country code.
- API: `PUT /api/v1/external-db/connections/:id/sources` and `/recipes` require the `updated_at` returned by the matching `GET`. They answer `409` (`external_db_versao_antiga`) when the connection has changed since that read.
- **Records only point to records of the same organization.** The database now applies this rule to every link between two company tables that a signed-in person writes, including the tables of optional modules installed now or later, and to sales, finance, agent, follow-up and import records whoever writes them. A reference that does not exist and one from another organization get the same answer.
- **Nuvemshop:** a store is connected to one organization at a time. Signing in to the store from another organization moves the connection there, disconnects the previous one and records the change in its audit log.
- **Voice calls:** the server alone records the linked device, and each voice session belongs to one channel.
- **AI agents:** the published version of an agent is always one of its own organization.
- **Sales:** a sale is shown as reversed only when every entry has its counter-entry.
- **Recurring entries:** when the entry of the month is not created, administrators get a notice in the Central with a link to Revenue.
- **Installer:** a new installation uses the code, database and images of the same published release.
- **Installer:** when the latest release is missing an image, a new installation uses the newest complete release and says which one. A version you chose is never swapped.
- **Images:** `stable` moves on the five images together, after all of them are tested.

### Fixed

- Disconnecting voice calls works again.
- A Nuvemshop connection has to be finished in the browser that started it. In another one, the page asks to start again.
- When the database refuses the last step of an install, update or restore, the installer always shows the cause.

### ⚠️ Requires attention

- The update does not delete any records. When it finds a link it cannot keep, it turns that link off and leaves a notice in the Central that says what to reconnect or choose again: a Nuvemshop store, a voice device, or the published version of an agent.
- Financial records are never changed by the update. If one needs review, administrators get a notice in the Central.
- External database: in customer conversations the assistant now reads only the rows of a customer it can identify and the tables and recipes marked as public. Open the connection screen, check the sample and mark the ones customers may see.
- External database: connections that identified the customer by e-mail lose that choice. Choose the column that holds the phone and, if the numbers have no country code, the country.

## [1.3.3] — 2026-12-28

### Changed

- New installations now use the s-actom/arcanexcrm repository and a separate set of container images for the app, worker, scheduler, voice agent and WaCalls.
- Installations on the previous release channel stay on that channel. Do not change their Git remote in isolation. Their updater verifies the installed revision against the release tags on that remote.
- The database schema is unchanged from 1.3.2.

## [1.3.2] — 2026-12-27

Correção. Se um ponto de IA da sua empresa usa a OpenAI com endereço próprio, confira esse endereço na tela de Provedores: a partir desta versão as chamadas desse ponto vão mesmo para ele.

### Corrigido

- **O endereço próprio da OpenAI passa a valer** A tela de Provedores aceitava um endereço próprio para a OpenAI e dizia que o texto ia para lá, mas as conversas e a leitura de imagens continuavam indo para a OpenAI. Agora vão para o endereço configurado, com as mesmas conferências de segurança dos outros serviços. O serviço precisa aceitar o formato Chat Completions e a sua chave da OpenAI; para um serviço com chave própria, use o provedor personalizado. Quem não configurou endereço, ou gravou o da própria OpenAI, não nota diferença.
- **Sem chave, o ponto com endereço próprio para em vez de trocar de destino** Quando a chave OpenAI da empresa está desativada, apagada ou não validada, o texto, a imagem ou o material desse ponto não segue para outro serviço. Se o banco não responder na hora de ler a escolha do painel, a chamada falha em vez de usar o padrão.
- **O endereço próprio vale em todas as tentativas e em todos os serviços** Quando o resumo do fim do atendimento volta duas vezes em formato inválido, a última tentativa ia para o modelo do agente. Se o ponto tem endereço próprio, ela agora fica nesse endereço, com a chave e o modelo escolhidos para ele. A mesma regra passa a valer para os outros serviços que aceitam endereço próprio, incluindo o provedor personalizado e a transcrição de áudio: sem chave, endereço ou modelo utilizável, nada segue para outro serviço, e o áudio que não pôde ser ouvido abre um aviso na Central. A reserva de modelo do agente também não tira uma conversa desse endereço: se ele falhar, a chamada é tentada de novo no mesmo lugar.
- **Cada chave só vai para o serviço a que pertence** Um ponto com endereço próprio e chave automática podia receber a chave fixa do agente. Agora usa a do próprio serviço. E a tela de Credenciais não deixa excluir a chave de um ponto com endereço próprio sem você escolher outra antes.
- **Quem prepara a base de conhecimento** Se a base foi preparada com o Google sem você ter escolhido, e o material tem endereço próprio em Provedores, nada é enviado até você decidir. A tela de Conhecimento mostra as duas opções.
- **O limite de gasto vale para todo áudio** Quando a leitura de imagens estava parada por falta de chave, a transcrição pelo modelo de conversa não conferia o limite do mês.
- **Lista de componentes das imagens arm64** A publicação gera a lista (SBOM) da arquitetura certa, sem passo manual.
- **Ferramenta de testes atualizada** O Vitest passa à 4.1.12, que corrige dois avisos de segurança. Ele não faz parte do sistema instalado.

## [1.3.1] — 2026-12-27

Atualização de segurança. Você não precisa fazer nada além de atualizar.

### Segurança

- **A chave de um serviço de IA próprio só vai para o endereço conferido** O endereço do serviço de IA que a empresa escolhe era conferido uma vez e procurado outra vez na hora de ligar. Agora o teste da chave e todas as chamadas ligam ao mesmo endereço que passou na conferência, com o certificado conferido pelo nome.

- **Endereço de serviço de IA não guarda usuário nem senha** Um endereço como `https://usuario:senha@servidor` é recusado na tela, na API e no banco de dados. Um que já estivesse guardado perde só o usuário e a senha na atualização, e a auditoria diz em que linha. Nenhuma chamada saía com ele: se o seu serviço pede uma chave, ela tem campo próprio, cifrado.

- **Um endereço preparado para travar já não ocupa o servidor** A limpeza das barras no fim de um endereço vindo de fora passou a levar sempre pouco tempo, qualquer que seja o tamanho.

### Corrigido

- **Redes sociais, mapas e construtores de site são reconhecidos pelo domínio** A prospecção deixa de confundir um site com nome parecido com o de uma rede social, do WhatsApp ou do Google Maps.

## [1.3.0] — 2026-12-26

### ⚠️ Requer atenção

- **Tokens de API seguem o acesso de quem os criou, e configurar a IA pede permissão própria** Só precisa agir quem tem uma integração ou um aplicativo ligado ao CRM por token. Quem usa o CRM só pelas telas não precisa fazer nada.

  1. Se a integração responder 401 depois de atualizar, quem criou o token já não faz parte da empresa. Crie outro com uma pessoa ativa e troque-o na integração.
  2. Se ela responder `Token missing required scope` ao configurar o agente de IA, crie um token com `mcp:read`, `mcp:write`, `role:admin`, `config:read` e `config:write`, e revogue o antigo.
  3. Um módulo conectado com a área de agentes deixa de listar as versões de um assistente pela API. Não há token que mude isso.

### Adicionado

- **Chat do site com cor de fundo e CSS, e menu de atendimento que volta** A janela do chat do site aceita cor de fundo e CSS próprio. O menu de atendimento sem IA pode voltar depois do atendimento fechado e levar o cliente à fila de um setor.

- **Desempenho em modo TV, e a conversão do funil inteiro para a IA** O Desempenho abre em tela cheia para uma TV (`/app/metrics?modo=tv`), com a meta do mês por loja, o ranking e o dia de hoje. O relatório do funil que a IA lê passa a dar a taxa de conversão do funil inteiro.

### Alterado

- **Publicar um agente mostra o que muda, e a memória espera aprovação** A caixa de publicar mostra as diferenças para a versão no ar e avisa quando um aplicativo deixou um rascunho. Uma regra que o agente anota na memória da empresa só vale depois de aprovada. A prévia de uma campanha avisa quando a etiqueta não existe.

- **Tokens de API seguem o acesso de quem os criou, e configurar a IA pede permissão própria** O token de API vale enquanto a pessoa que o criou fizer parte da empresa, e com o papel que ela tem. Ler ou alterar a configuração do agente de IA por token pede papel de administrador e as permissões de configuração. Um token não lê nem altera contato marcado como pessoal.

### Corrigido

- **Cópia de segurança e restauração conferem mais** A cópia confere o arquivo compactado inteiro antes de o guardar. A restauração confere se as chaves que protegem os segredos voltaram, e ignora as tabelas próprias do Supabase que o destino não aceita, dizendo quais. As fontes de dados externas ficam visíveis para a IA em qualquer instalação.

- **Passagem para humano que falha a meio avisa a equipe, e contato escondido continua escondido** Se um passo da passagem para humano falhar, a conversa entra na fila, a IA para de responder e a equipe é avisada. Quem não vê um contato deixa de conseguir ligar dados novos a ele. Um colega convidado para uma conversa a lê e responde sem ver a ficha do contato.

- **Vendas transferidas e avisos de loja contam uma vez só** Um negócio levado para outro funil deixa de contar duas vezes nos relatórios e nas conversões. Um aviso repetido da Loja Integrada é guardado uma vez, e um aviso antigo não substitui dados mais novos. Uma linha de importação que falha a meio mantém ligação ao que já criou, para que desfazer o lote o encontre.

## [1.2.0] — 2026-12-24

### ⚠️ Requer atenção

- **Pedidos errados de uma IA de fora passam a ser recusados** Só precisa agir quem tem uma integração própria ligada ao CRM pelo MCP. Quem usa o CRM só pelas telas não precisa fazer nada.

  1. Antes de atualizar, confirme com quem fez a integração se ela sabe tratar respostas marcadas como erro.
  2. Se ela parar depois de atualizar, leia a mensagem: `unknown argument(s)` traz o nome do argumento a mais. Tire esse argumento da chamada.
  3. Se não der para mudar a integração, ponha `MCP_UNKNOWN_ARGUMENTS=ignore` no arquivo `.env` e recrie o contêiner do app (reiniciar não basta). O CRM volta a ignorar argumentos a mais.
- **A atualização e a cópia de segurança avisam o que falta guardar** Atualize fora do horário de mais movimento. No nosso ensaio, com 52 mil contatos e 502 mil mensagens, o CRM ficou cerca de um minuto sem responder. Chamadas de voz da IA em curso são cortadas.

  Guarde uma cópia do `.env` fora do servidor, junto com cada cópia de segurança. Sem ele, num servidor novo, é preciso escrever de novo as chaves de IA e as outras senhas guardadas no CRM, e os códigos de recuperação do segundo fator deixam de servir.
- **Vendas antigas são corrigidas pela atualização** Totais e datas de vendas podem mudar, inclusive em meses fechados. Se você enviou esses números a alguém, confira de novo.

  Se aparecer o aviso "Vendas repostas: confira o valor", abra cada venda da lista. O histórico mostra o valor antigo e o atual.

### Adicionado

- **Mais canais e mais lojas** SMS na mesma caixa de entrada: recebe texto e foto, e responde só com texto. Comentários do Instagram com palavra-chave podem disparar uma automação e uma resposta privada; em conexões que já existiam, clique uma vez em "Ressincronizar webhook". Pedidos da Yampi e da Loja Integrada entram em Pedidos. SMS, Yampi e Loja Integrada são recursos opcionais e vêm desligados.

- **A IA faz mais, com mais controle** A IA pode responder citando a mensagem do cliente, nos canais que permitem, e preencher os campos do negócio que você marcar. O horário do agente pode ser diferente em cada dia e passar da meia-noite. O teste do agente aceita um contato cadastrado, e cada empresa pode escolher o seu serviço de transcrição de áudio.

- **Caixa de entrada mais completa** Dá para etiquetar várias conversas de uma vez, marcar como não lida, mencionar pessoas num grupo, enviar um produto do catálogo, agendar mensagem com anexo e enviar sem a assinatura do atendente. Na janela Transferir, dá para escolher uma fila. Do funil, responde-se ao cliente sem sair do quadro.

- **Cada vendedor pode ver só os seus contatos** No modo "Só os seus", a empresa pode esconder também os contatos de outros vendedores. A opção vem desligada. Os módulos conectados, que rodam em outro sistema, usam uma chave própria e não seguem esta opção.

- **Atualização com hora marcada** Quem administra a instalação escolhe o dia e a hora da atualização, e todos os usuários são avisados. Cada empresa pode pôr até cinco ferramentas externas no menu. No módulo Empresas e pessoas, que é opcional, o administrador pode desfazer uma importação.

- **Francês e português de Portugal** São dois idiomas novos na interface. O francês cobre as telas principais, com o resto em português, e ainda não foi revisto por um falante nativo.

- **Módulos para hotéis e clínicas** O módulo Hotelaria recebe as reservas do sistema do hotel e acompanha a estadia pelo WhatsApp. O módulo Feegow, ainda em piloto, marca consultas particulares. Os dois são opcionais e vêm desligados.

### Alterado

- **Pedidos errados de uma IA de fora passam a ser recusados** Uma IA ou integração ligada pelo MCP recebe erro quando manda um argumento que a ferramenta não tem. Parte das outras recusas do CRM também passa a vir marcada como erro, e não como sucesso.

- **A atualização e a cópia de segurança avisam o que falta guardar** A cópia de segurança avisa que não leva o arquivo `.env`. Com o Supabase na nuvem, avisa também que não leva os anexos das conversas. Já era assim, mas nada na tela dizia.

- **O limite diário do WhatsApp vale em mais envios** Passa a valer também para mensagens agendadas, pesquisa de satisfação e lembretes de tarefa. O que o atendente digita na conversa não é segurado. Quando o limite do dia enche, as mensagens agendadas esperam e mostram o motivo. A pesquisa e o lembrete não são enviados nesse dia.

- **Quando não sabe, a IA diz que não sabe** Ela pergunta se o cliente quer falar com uma pessoa, e chama alguém se ele quiser. Antes prometia confirmar com a equipe e ninguém era avisado. Conte com mais conversas chegando à equipe.

- **Valores como 1,300 são recusados em português** Em empresas que usam real, "1,300" deixa de ser aceito na tela e na importação do catálogo, porque pode querer dizer duas coisas. Escreva 1300 ou 1.300.

- **Senha nova com pelo menos 12 caracteres** Senhas comuns também são recusadas. Quem já tem conta continua entrando com a senha atual.

- **Restaurar uma cópia ficou mais rigoroso** O CRM fica desligado até as regras de acesso do banco conferirem. No mesmo projeto, as contas que já existem ficam como estão.

- **Cada papel passa a escrever só onde o seu papel o permite** Quem só tem acesso de leitura já não consegue apagar nem alterar dados da
  empresa por fora das telas. O arquivo bruto das mensagens recebidas de fora passa a
  ser visível só para administradores e é apagado quando o contato é anonimizado.
  Na agenda ligada, um colega vê apenas os horários ocupados, sem a identificação
  da conta de calendário do outro.

### Corrigido

- **Vendas antigas são corrigidas pela atualização** Vendas reabertas sem ninguém pedir, ao avançar para o pós-venda no funil Pedidos de fábrica ou ao arquivar a etapa em que foram ganhas, voltam a ficar ganhas, com a data original. Datas de ganho e de perda erradas são corrigidas, e uma venda com 100% de desconto deixa de contar 1 centavo.

- **Mais de 450 correções** Abrangem mensagens, agenda, funil, relatórios, permissões e instalador. Os números de meses fechados em "Leads por origem" e "Conversas e vendas" podem mudar, porque passam a usar a origem que o contato tinha na data. Números de telefone sem o código do país usam agora o país da empresa.

- **Biblioteca hono atualizada** A versão 4.13.28 fecha avisos de segurança publicados pelo projeto hono. Não encontramos no CRM uso direto das partes afetadas.

## [1.1.0] — 2026-12-18

### Adicionado

- **Instale o CRM no seu computador, sem domínio e sem conta Supabase** O instalador agora pergunta onde o CRM vai ser usado e instala tudo num só computador com Linux, macOS ou Windows. Ele também fala inglês, e não para mais depois de instalar o Docker nem em servidores com limite baixo de arquivos abertos. Quem já tem o CRM instalado não precisa fazer nada.

### Alterado

- **Identidade principal ARCANEX e inventário de licenças e SBOM nas imagens** A apresentação dos repositórios e a identidade principal dos produtos passam a usar ARCANEX. As imagens distribuídas incluem os avisos disponíveis das dependências Node.js e Go/WaCalls, e o workflow de release anexa um SBOM CycloneDX por imagem e arquitetura, gerado a partir das imagens publicadas. O inventário de release cobre todas as dependências Node.js sem pacotes em falta, e as referências de texto e fonte das licenças não-MIT são verificadas antes da publicação. As instalações existentes, os nomes técnicos e as configurações guardadas não mudam; ninguém precisa de fazer nada.

## [1.0.2] — 2026-12-07

### Added

- Official Arcanex burgundy-and-gold X monogram as the product mark in the
  login, onboarding, sidebar, favicon, generated app icons, documentation and
  GitHub showcase; transparent light/dark variants preserve the supplied
  geometry.
- A real English fresh-install onboarding E2E proof with screenshots covering
  login, welcome, WhatsApp, agent training, pipeline, completion and workspace.
  The test fails if Portuguese copy or the old pipeline labels reappear.

### Changed

- English is the default for every fresh installation: installer, bootstrap
  owner, default organization, database vocabulary, default pipeline and stages,
  default agent name/instructions, funnel fallback packages and agent capability
  labels are localized; Portuguese and Spanish remain supported.
- The Arcanex identity is scoped to the public/login and onboarding surfaces so
  the official burgundy accent is used where a new operator first meets the
  product, while existing semantic colors stay calibrated and accessible.

### Fixed

- Write locale vocabulary to `crm_pipelines` instead of the non-existent
  `organizations.vocabulary` column, which broke organization creation.
- Keep test fixtures at the Portuguese source locale while pinning individual
  users that must exercise the English default.
- Align the LGPD signed-link assertion with the documented 24-hour link lifetime.

## [1.0.1] — 2026-12-06

### ⚠️ Requires attention

- v1.0.1 generates an installation-specific Server Actions encryption key.
  Existing installations receive it on the next `update.sh`; a fresh install
  receives it from `install.sh`.
- The public v1.0.0 image contains Next.js build-time Server Actions and Preview
  Mode keys. No exploitable consumer was found in this app; see
  [docs/security/nextjs-build-keys.md](docs/security/nextjs-build-keys.md).
- Upgrade to v1.0.1. Do not overwrite the immutable v1.0.0 image tags.

### Security

- Generate `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` per installation, preserve it on
  update, and pass it to the app at runtime.
- Add a source regression test and an image gate that fail if the runtime key is
  baked into the image, a build key reaches browser static assets, a dotenv file
  enters the image, or the app starts using bound Server Actions or Preview/Draft
  Mode.
- Publish the evidence-based assessment, residual risk and containment guidance
  for the v1.0.0 images.

### Fixed

- Remove legacy historical release tags from the shell/database isolation
  gates.
- Keep the fresh-onboarding E2E suite in Portuguese and allow English in the
  bootstrap owner script.
- Align the remaining English-default locale tests.

## [1.0.0] — 2026-12-06

### ⚠️ Requires attention

- Node 22 is required for development. The release tooling refuses older runtimes.
- The global WebSocket implementation is required by the realtime client; polyfills are not supported.
- Review the new image namespace, telemetry defaults and self-host paths before updating an existing installation.

### Changed

- Independent Arcanex CRM identity, repository and release line.
- Removed legacy promotional, affiliate, sponsorship, social and community
  material from the public tree; internal evidence, course and process assets
  archived outside the published repository.
- Self-host kit renamed to `selfhost-kit`; operator template renamed to
  `.env.selfhost.example`; start and uninstall scripts renamed to English.
- Telemetry is operator-owned and disabled by default; the legacy community
  Sentry DSN and consent token were removed.
- Installer, release workflow and extension catalog no longer depend on
  legacy-controlled domains or the legacy marketing site.
- Public identity documents rewritten in English: README, ARCHITECTURE,
  VISION, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, ROADMAP and TRADEMARKS.

### Platform

- Multi-tenancy remains enforced by row-level security through `fn_user_org_ids()` and the application role guards.
- The public REST and MCP contracts are unchanged except for the documented identity and telemetry changes.

### Added

- MIT license, trademark disclaimer and third-party notice.
- Release plan that distinguishes implemented, tested, production-validated and
  planned capabilities.

### Preserved

- MIT license terms.
- Public Git history and release tags.
- CRM, inbox, WhatsApp, automation, AI agent, MCP, RAG, voice, audit and
  self-host capabilities.
- Database baseline installation path and existing API/environment contracts.

### Known limitations

- Unit baseline before transformation was not fully green: 5 tests failed for
  environment/tooling reasons (locale ordering and `tsx --eval` CJS interop).
- Shell suite could not run fully on macOS because `flock` is unavailable.
- Database and end-to-end suites require Docker and were deferred in the
  initial baseline.
- English UI catalog and documentation translation are in progress.
