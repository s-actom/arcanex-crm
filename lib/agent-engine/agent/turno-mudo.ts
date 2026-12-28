import { tool } from '../edge/llm/run-model-call';
import { z } from 'zod';

/**
 * TURNO MUDO — o turno de resposta que terminou sem mensagem ao cliente.
 *
 * A resposta ao cliente só sai por `send_message`/`send_template`; o texto que o
 * modelo escreve fora delas não chega a ninguém. Medido numa instalação real
 * (06/10/2026): o cliente mandou os dados de entrega, o agente gravou o pedido,
 * perguntou o sobrenome em TEXTO SOLTO e encerrou — `messages_sent: 0`, sem
 * veto, sem descarte, e o cliente ficou sem resposta logo depois de passar os
 * dados. Nada no motor percebia.
 *
 * O silêncio às vezes é decisão, e aí não há o que corrigir:
 * - algo SAIU (`enviadas > 0`) — a conversa foi respondida;
 * - o turno foi DESCARTADO como obsoleto (o cliente escreveu de novo; o turno
 *   da mensagem nova responde a tudo);
 * - a conversa foi passada à equipe (o aviso da escalação é do sistema);
 * - o cap de envio do número barrou (o turno é reagendado mais abaixo);
 * - a cadeia vetou com um código que manda PARAR (opt-out, contato interno,
 *   conversa com a equipe, LGPD): reescrever não muda o veredito.
 *
 * ⚠️ Tentativa de envio que levou VETO não é razão legítima — e já foi. A
 * regra antiga exigia `tentativasDeEnvio === 0` com o argumento "o veto já
 * ensinou". Medido no teste 10 do aceite (2026-10-25, job 217c6925): o modelo
 * chamou `send_message` 2×, o `agenda_stall` vetou as duas (o erro de ensino
 * voltou DENTRO do loop) e ele encerrou o turno com texto solto — a correção
 * era o único caminho de recuperação e a regra a suprimiu. Resultado: cliente
 * sem resposta e agenda intacta. Veto não entregou nada; quem mede silêncio
 * defeito é `enviadas`, não tentativas.
 *
 * Fora disso, o motor pede UMA correção, com a mesma conversa e as mesmas
 * ferramentas — o mesmo desenho de `fecharOTurno` para o JSON de fechamento. O
 * modelo ainda pode decidir não responder, mas precisa declarar essa decisão
 * pela ferramenta exclusiva da correção; texto solto não comprova silêncio legítimo.
 */
export const DECISAO_EXPLICITA_DA_CORRECAO =
  'Pergunta ou solicitação pendente do cliente precisa de resposta por send_message. ' +
  'Só se não houver nada pendente e o silêncio for deliberado, chame finish_without_reply com ' +
  'um dos motivos previstos. Texto fora das ferramentas não encerra esta correção com sucesso. ';

const TERMINOU_SEM_MENSAGEM =
  'Este turno terminou SEM nenhuma mensagem ao cliente: texto escrito fora de send_message não chega a ele. ' +
  'Se você tem algo a dizer ao cliente (resposta, pergunta, resumo do pedido), chame send_message agora, ' +
  'no idioma da conversa, com o texto final. ';

const RECEITA_DA_AGENDA =
  // AGENDA — a receita do caso que a correção JÁ recebeu e errou (medido no
  // teste 10 do aceite, 2026-10-26, job 5ca40cb3): o diálogo trazia o veto
  // `agenda_stall` ("você afirmou confirmado sem a ferramenta") e a correção
  // resolveu isso como NOVO agendamento — chamou crm_find_and_book_appointment,
  // criou uma SEGUNDA consulta (30/10 09:00) e a original (29/10) ficou intacta.
  // O ensino do veto só lista ferramentas sem dizer qual serve para REMARCAR;
  // este bloco diz o caminho (localizar SEM `dia` — o dia chutado devolve lista
  // vazia, medido nos turnos 1 e 2 — e MOVER com crm_reschedule_appointment) e
  // a ordem (mudar a agenda ANTES de responder). Só vale quando o erro de ensino
  // no diálogo é de agenda; noutras conversas a condição não casa e o modelo
  // segue o parágrafo de cima.
  'Se o erro de ensino neste diálogo é de AGENDA (você afirmou um horário confirmado sem ferramenta) ' +
  'e o cliente está mudando um compromisso já marcado: localize-o com crm_list_appointments usando SÓ ' +
  'o contact_id — sem `dia`, porque o dia que você chutar devolve lista vazia e você não acha o ' +
  'compromisso — e MOVA o mesmo compromisso com crm_reschedule_appointment. Nunca use ' +
  'crm_book_appointment nem crm_find_and_book_appointment para remarcar: eles criam um SEGUNDO ' +
  'compromisso e deixam o antigo no lugar. Só depois de a agenda ter mudado de fato (a resposta ' +
  'trouxe "remarcado: true"), mande a confirmação por send_message com o resultado real; se a ' +
  'agenda não mudou, avise por send_message em vez de confirmar.';

/** The draft's correction: the model may still declare that nothing needs an answer. */
export const CORRECAO_DO_TURNO_MUDO = TERMINOU_SEM_MENSAGEM + DECISAO_EXPLICITA_DA_CORRECAO + RECEITA_DA_AGENDA;

/**
 * The live turn's correction. Whether an answer is owed was already decided, from what the customer
 * wrote (`fecho-do-turno.ts`), so silence is not offered.
 */
export const correcaoAoVivo = (soEspera: boolean): string =>
  (soEspera
    ? 'Neste turno você só pediu ao cliente que esperasse, e não há outro turno a seguir: ninguém vai voltar com a resposta. ' +
      'Chame send_message agora, no idioma da conversa, com a resposta final. Não repita que vai verificar. '
    : TERMINOU_SEM_MENSAGEM) +
  'O cliente está à espera de resposta. Se você não a tem, diga com clareza o que pode e o que não pode responder, ' +
  'ou passe a conversa para a equipe. Texto fora das ferramentas não chega a ninguém. ' +
  RECEITA_DA_AGENDA;

/**
 * What the model says about each message of a turn whose answer is owed. This decides, not the text:
 * the lists of phrases know few words of few languages, and may only add to what is owed. Required in
 * the schema the model sees. Left out, it goes back once (`FALTA_DECLARAR`); left out again, the
 * message leaves and counts as no answer.
 */
export const CAMPO_AINDA_FALTA_RESPONDER = {
  ainda_falta_responder: z
    .preprocess(
      (v) => (v === true ? 'eu_neste_turno' : v === false ? 'nao' : v),
      z.enum(['nao', 'pergunto_ao_cliente', 'eu_neste_turno', 'uma_pessoa']),
    )
    // Outside the values the model is offered, on purpose.
    .catch('por_dizer' as 'nao')
    .describe(
      'Depois desta mensagem, o cliente ainda fica à espera de resposta? ' +
        '"nao": a mensagem responde a tudo o que ele pediu. ' +
        '"pergunto_ao_cliente": agora é ele que tem de responder, escolher ou confirmar. ' +
        '"eu_neste_turno": você só avisa que vai verificar, ou pede que ele espere; mande a resposta neste mesmo turno ' +
        'e, se não a tiver, passe a conversa para a equipe. ' +
        '"uma_pessoa": a mensagem diz que alguém da equipe vai ver ou responder; só sai com um caso já aberto. ' +
        'Para passar a conversa a uma pessoa não mande mensagem: chame a ferramenta, e o sistema avisa o cliente.',
    ),
};
export type AindaFaltaResponder = 'nao' | 'pergunto_ao_cliente' | 'eu_neste_turno' | 'uma_pessoa' | 'por_dizer';

export const FALTA_DECLARAR = {
  code: 'falta_declarar',
  message:
    'A mensagem não saiu: falta o campo ainda_falta_responder. Repita a mesma chamada com ele preenchido: ' +
    'nao, pergunto_ao_cliente, eu_neste_turno ou uma_pessoa.',
} as const;

/**
 * Teto de passos da correção. Folgado, não arbitrário: com 3 a correção do teste 10
 * (2026-10-26, job 5ca40cb3) gastou os três em ferramentas de agenda e parou antes do
 * send_message (`messages_sent: 0`). A receita de remarcar são 4 saídas de modelo
 * (localizar → slot → mover → enviar); 6 deixa folga sem deixar de ser limite — a
 * correção continua UMA chamada. Quem mede se a correção bateu no teto usa o MESMO número.
 */
export const PASSOS_DA_CORRECAO = 6;

export function turnoMudoPedeCorrecao(t: {
  /**
   * `send_message`/`send_template` chamados (vetados inclusive). Informativo —
   * NÃO gateia: tentativa vetada não entregou nada ao cliente (ver a nota
   * "VETO não é razão legítima" no cabeçalho deste arquivo).
   */
  tentativasDeEnvio: number;
  /**
   * A cadeia vetou um envio com um código que manda PARAR (stop/LGPD —
   * `VETOS_IRREVOGAVEIS`). Diferente do veto de ensino, aqui a correção pediria
   * ao modelo que tentasse de novo o que o veto proíbe: o silêncio é a decisão.
   */
  vetoIrrevogavel: boolean;
  enviadas: number;
  /** The last message that left only asked the customer to wait. */
  soEspera?: boolean;
  turnoDescartado: boolean;
  passouParaAEquipe: boolean;
  capDeEnvio: boolean;
}): boolean {
  return (
    (t.enviadas === 0 || t.soEspera === true) &&
    !t.vetoIrrevogavel &&
    !t.turnoDescartado &&
    !t.passouParaAEquipe &&
    !t.capDeEnvio
  );
}

/**
 * Decisão local e sem efeitos: não envia, não escreve no CRM nem transfere a conversa.
 * Existe só na correção. Uma tentativa de envio NA CORREÇÃO impede usar o
 * silêncio para esconder esse veto. A leitura também revalida o contador, pois
 * ferramentas do mesmo passo podem executar em paralelo.
 */
export function criarEncerramentoSemResposta(tentativasDeEnvio: () => number) {
  const motivos = z.enum(['acknowledgement_only', 'conversation_closed', 'automatic_message']);
  let motivo: z.infer<typeof motivos> | null = null;
  const declarado = () => motivo !== null && tentativasDeEnvio() === 0;

  return {
    declarado,
    motivo: () => declarado() ? motivo : null,
    ferramenta: tool({
      description:
        'Encerra esta correção sem resposta apenas quando não há pergunta ou solicitação pendente. ' +
        'Use acknowledgement_only para mero agradecimento/confirmação sem pedido, conversation_closed ' +
        'para conversa encerrada sem pendência ou automatic_message para mensagem automática sem pedido. ' +
        'Não use após tentativa de envio barrada nesta correção: corrija pela ferramenta de envio.',
      inputSchema: z.object({ reason: motivos }).strict(),
      execute: async ({ reason }) => {
        if (tentativasDeEnvio() > 0) {
          return {
            ok: false as const,
            error: {
              code: 'reply_already_attempted',
              message: 'Houve tentativa de resposta nesta correção. Corrija o envio; silêncio não resolve o veto.',
            },
          };
        }
        motivo = reason;
        return { ok: true as const, decision: 'no_reply' as const, reason };
      },
    }),
  };
}


/**
 * A omissão de ferramenta é medida DEPOIS da chamada, nunca imposta ao provedor
 * com tool_choice. Texto solto sem tentativa anterior não comprova uma decisão.
 *
 * Preserva #2938/#4665: um veto ANTES da correção seguido de silêncio normal não
 * abre caso/aviso sozinho. Truncamento, teto e nova tentativa barrada continuam
 * sendo sinais separados de falha, avaliados pelo turno.
 */
export function correcaoTerminouSemDecisao(t: {
  tentativasAntesDaCorrecao: number;
  enviadas: number;
  candidatos: number;
  silencioDeclarado: boolean;
}): boolean {
  return t.tentativasAntesDaCorrecao === 0 &&
    t.enviadas === 0 && t.candidatos === 0 && !t.silencioDeclarado;
}
