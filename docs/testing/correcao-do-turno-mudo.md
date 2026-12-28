# Correção do turno mudo: decisão explícita

> **In a live turn silence is no longer the model's to declare.** Whether the customer is owed an answer is
> decided from what is in the database (`lib/agent-engine/agent/fecho-do-turno.ts`). `finish_without_reply` is
> offered only in the assisted draft. What follows describes the draft wherever it says that the model may
> declare silence; the live turn is described in "The live turn", below.

A recuperação existente de um turno sem resposta continua limitada a uma chamada de modelo, com até seis etapas. Nenhuma etapa força `toolChoice`: o provedor pode devolver texto e o SDK retorna normalmente. O runtime confere o desfecho depois da chamada; não depende de um gateway aceitar uma opção para continuar o atendimento.

A recuperação acrescenta `finish_without_reply`. A ferramenta apenas declara uma decisão local, com motivo enumerado, e encerra o laço independentemente do modo de parada após envio. Não grava no CRM, não envia e não transfere a conversa. A chamada aparece na trilha de ferramentas, sem guardar os argumentos. Perguntas ou solicitações pendentes continuam precisando de resposta pelas ferramentas de envio e pela cadeia de validação existente.

Uma tentativa de envio dentro da correção impede usar essa declaração para encobrir o novo veto. O contador é conferido também depois da execução de ferramentas paralelas. Truncamento já observado continua sendo falha mesmo se o modelo declarar silêncio depois.

Se o modelo encerra a correção sem resposta nem decisão válida, e não houve tentativa de envio antes dela, o turno usa o caminho terminal existente (`correction_no_decision_failed`); a prévia assistida recebe `correction_no_decision`. Isso vale tanto para texto solto na primeira etapa quanto depois de uma consulta, sem lançar `ToolChoiceViolationError`. Não há nova rodada de recuperação e texto solto nunca é convertido diretamente em mensagem. Opt-out, LGPD, descarte por mensagem mais recente, passagem à equipe e limite de envio preservam suas isenções.

## The live turn

When a live reply turn ends without a complete answer, the first line that applies decides:

1. The customer may not be written to (blocked, anonymized, internal contact, a rule that silences), a person has the conversation, or nothing is waiting: the turn closes.
2. Another reply turn of the conversation will read the message: it waits, at most 30 minutes.
3. A case opened after the message, a pending draft, or settings that already left the customer out when the message arrived: it closes.
4. The customer asked for nothing. Courtesy has to be proven word by word (`cortesia.ts`): it closes in silence.
5. The model is asked for the answer once. The request is recorded in the job before the call, and there are at most two per conversation and hour.
6. A person: the customer is told, the AI is silenced, and the team gets **one** notice (`handoff`) with the reason in it.

A message that only asks the customer to wait is not an answer. It is marked `so_espera` in its metadata, from the optional field `ainda_falta_responder` or from the text itself. Our own notices are marked `aviso_de_escalacao` and answer nothing either.

#2938 stands for what it was about: a "thank you" the model leaves unanswered opens no case and calls nobody. A request the model leaves unanswered is not that, even if it declares silence: it opens no case and moves no deal, but it reaches a person. With cases enabled, a real failure (truncated, blocked again, out of steps) opens the case, and the case covers the message.

Antes do efeito terminal, `guardServiceEffect()` reconfirma o claim e a fronteira do atendimento. Se uma pessoa usou Assumir enquanto o modelo devolvia só texto, a recusa continua para o descarte canônico do worker, antes de caso, aviso ou movimento de funil. A guarda fica fora dos catches de melhor esforço, para a perda de autoridade não virar aviso indevido.

## Verificação

- `lib/agent-engine/edge/llm/run-model-call.test.ts`: geração e streaming não recebem escolha obrigatória de ferramenta.
- `lib/agent-engine/agent/turno-mudo.test.ts`: SDK real com provedor dublê, parada explícita sem escritas, texto fora de ferramentas sem exceção, omissão versus silêncio após veto anterior, tentativa paralela e motivo livre recusado.
- `tests/invariants/fecho-do-turno-na-base.test.ts`: how every reply turn closes, on a real database, with a crash after each step of the handover.
- `tests/unit/turno-mudo-pede-correcao.test.ts`: gates de recuperação e instrução canônica.
- `tests/unit/correcao-do-turno-mudo-so-escala-com-falha.test.ts`: uma correção, teto compartilhado, trilha e encaminhamento da falha.
- `lib/agent-engine/agent/previa-desfecho-sem-candidato.test.ts`: ausência de decisão distinta de silêncio deliberado; precedência das falhas e impedimentos existentes.
- `tests/invariants/turno-mudo-pede-uma-correcao.test.ts`: handler completo contra banco efêmero; inclui sucesso, provedor sem ferramenta e sem exceção com casos ligados/desligados, silêncio declarado, controles originais de veto/silêncio, truncamento, avisos e Assumir durante a correção sem ferramentas, com casos ligados e desligados. Requer o gate de banco do repositório e não deve apontar para banco de cliente.

- `tests/invariants/previa-assistida-propoe-sob-pedido.test.ts` verifica o rascunho persistido depois da mesma sequência de duas chamadas. Quando a correção omite a decisão, o código é `correction_no_decision`. Quando ela encerra pela ferramenta de silêncio, o código é `no_candidate`. Nos dois casos, o corpo do rascunho fica vazio.

Para reproduzir os cenários de banco com o baseline do projeto, execute em um checkout de testes:

```bash
pnpm test:db tests/invariants/turno-mudo-pede-uma-correcao.test.ts tests/invariants/previa-assistida-propoe-sob-pedido.test.ts
```

## Living System Checklist

1. **Entrada.** `runAgentTurn()` e `executarTurnoDoAgente()` em `lib/agent-engine/agent/inbound-turn.ts` recebem o contexto real do atendimento. A recuperação reaproveita histórico, resultado da primeira chamada e ferramentas; o rascunho assistido compartilha esse caminho.
2. **Saída.** `runModelCall()` recebe a correção sem forçar a escolha de ferramenta. A resposta passa por `send_message`/`send_template` e suas proteções existentes. `criarEncerramentoSemResposta()` em `agent/turno-mudo.ts` registra somente uma decisão local; não envia, escreve no CRM ou transfere.
3. **Registro.** `envolverFerramentasComTraco()` em `agent/traco-do-turno.ts` registra nome, estado, erro e duração; `runAgentTurn()` persiste `agent_turn_traces`. Permanecem `llm_calls` e o log com `silencio_declarado`/`sem_desfecho`. A falha terminal usa `insertInboxItem()` ou `openCase()` existentes.
4. **Tela.** A falha sem decisão aparece em `app/app/ai/inbox/_components/AgentInboxList.tsx` ou em `CaseList`/`CaseDetail`, conforme a configuração existente. O novo texto usa `lib/i18n/avisos-da-central.ts`. **Dívida preexistente:** o detalhe do traço real tem API em `/api/v1/ai/turn-traces`, mas sua UI está registrada na issue 3201; `RunDetailDrawer`/`RunTrace` não comprovam essa visibilidade para execuções reais.
5. **Porta.** `lib/navigation/catalogo.ts`, projetado por `registry.ts`, já expõe IA → Alertas (`/app/ai/inbox`) e Casos (`/app/ai/cases`). `lib/ai/inbox-destino.ts` resolve o aviso `other/conversation` para `/app/inbox/{id}`, respeitando organização e acesso. Não há rota nova.
6. **Próximo passo.** A recuperação é única, limitada por `Math.min(maxSteps, PASSOS_DA_CORRECAO)`, com teto de seis passos. Se o turno vivo acaba sem resposta completa, a conversa passa a uma pessoa, com um só aviso (ver "The live turn"). A marca `fecho_pendente`, posta quando o trabalho é reservado, só sai com a decisão: uma queda, um cancelamento ou um despacho morto são fechados pela varredura.
7. **Configuração.** Não há configuração nova: desfecho explícito é uma regra mecânica da recuperação. Modelo, instruções e ferramentas permanecem na versão do agente. `cases_enabled`, exposto na seção Casos humanos do `AgentForm.tsx`, decide o mecanismo humano; desligado, há aviso na Central.
8. **Continuidade IA ↔ humano.** O caso recebe `title`, `summary`, `blocker` e `buildCaseContextSnapshot()`; o aviso aponta para a conversa. `CaseReplyPanel.tsx` envia a decisão a `POST /api/v1/ai/cases/[id]/reply`; `resolved`/`need_lead_info` registram decisão e enfileiram `case_reply_turn` na mesma transação. Resolver um aviso não reenvia mensagem nem reproduz o turno.
9. **Retorno.** A ausência de entrega altera a próxima chamada, que recebe a correção e a ferramenta de decisão. A omissão sem tentativa anterior entra no mecanismo de falha existente após a resposta normal do provedor. A resposta humana ao caso volta como entrada estruturada. Não há treinamento automático nem edição de prompt em produção.
10. **Mapa.** O nó `turn` em `docs/architecture/agent-turn.workflow.json` foi anotado com a recuperação única, teto de seis passos e desfechos explícitos. Não há novo módulo topológico. `central-avisos.architecture.json` já descreve produtor → Central → destino → resolução; `retencao-de-historico.architecture.json` declara a dívida da UI do traço real.

`guardServiceTools()` em `lib/atendimento/fronteira-server.ts` continua validando a fronteira do atendimento antes da execução da ferramenta. Essa validação não transforma a decisão local em escrita nem cria caminho alternativo até o canal. Graphify não estava disponível; os consumidores foram confirmados por busca e leitura do código.
