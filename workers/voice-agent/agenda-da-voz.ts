/**
 * workers/voice-agent/agenda-da-voz.ts
 *
 * A AGENDA DENTRO DA LIGAÇÃO — o que o agente de voz pode fazer com ela.
 *
 * O agente de TEXTO já marca consulta pelo MCP (`lib/mcp/tools/agendamento.ts`),
 * mas a voz não tinha nenhuma dessas ferramentas: quem ligava ouvia "vou
 * verificar" e o horário não era marcado. Este arquivo é a PONTE, e ele não
 * reimplementa nada: cada operação chama o `handler` de verdade da tool de
 * texto, com o `McpContext` montado a partir da LIGAÇÃO.
 *
 * Por que aqui (worker) e não no bridge:
 * - o bridge (`audioSocketBridge.ts`) fala com a OpenAI e não conhece banco —
 *   ele só declara as tools, guarda o preparo pendente da ligação e devolve
 *   TEXTO curto para o modelo falar;
 * - `supabase`, `organizationId` e `contactId` vêm da linha de `voice_calls`
 *   (workers/voice-agent/index.ts), nunca dos argumentos da tool.
 *
 * ⚠️ AUTORIZAÇÃO: os handlers são chamados DIRETO, sem passar pelo
 * `requiresRole`/`requiresScope` do MCP (`lib/mcp/types.ts`). Isso é de
 * propósito e é o desenho: numa ligação não existe token de API nem papel de
 * usuário — a autorização é ter entrado na fila do SIP, o agente estar
 * configurado para aquela organização e quem administra ter ligado
 * `config.agenda_na_ligacao` (desligada de fábrica; tudo checado em
 * `handleAudioSocketConnection` antes de abrir a sessão paga). O caminho de TEXTO continua com a régua dele,
 * intacta: nada aqui afrouxa o `guard` do MCP.
 */

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import { diaLocalISO } from "@/lib/agenda/fuso";
import { MOTIVOS_DO_SERVICO } from "@/lib/agenda/servicos/motivos";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { auditMcpToolCall } from "@/lib/mcp/audit";
import type { McpContext } from "@/lib/mcp/types";
import {
  crmBookAppointment,
  crmFindFreeSlots,
  crmListAppointments,
  crmListEventTypes,
  crmRescheduleAppointment,
} from "@/lib/mcp/tools/agendamento";
import { rotuloLocal } from "@/lib/tempo/agora";

/** Dias que a voz olha para a frente quando a pessoa não diz o dia. */
const DIAS_A_FRENTE_PADRAO = 7;
/** Teto de opções FALADAS por resposta — mais que isso vira lista de telefone. */
const OPCOES_FALADAS = 3;

const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
] as const;

/**
 * O contrato que o bridge consome. Tudo devolve TEXTO pronto para o modelo
 * falar: nada de JSON, nada de UUID (`compromisso.id` morre aqui dentro).
 */
export interface ArgsDeHorarios {
  tipo: string;
  dia?: string;
  dias_a_frente?: number;
}

export interface ArgsDeCompromissos {
  dia?: string;
}

export interface ArgsDePreparo {
  tipo: string;
  hora: string;
  dia?: string;
  dias_a_frente?: number;
  remarcar?: boolean;
}

export interface PreparoDaVoz {
  operacao: "marcar" | "remarcar";
  /** Argumentos do handler, SEM organização e SEM contato — os dois vêm da ligação. */
  args: Record<string, unknown>;
  /** Frase pronta para ser LIDA EM VOZ ALTA: tipo, dia e hora. */
  resumo: string;
}

export interface RecusaDaVoz {
  recusa: string;
}

export interface AgendaDaVoz {
  listarTipos(): Promise<string>;
  horariosLivres(args: ArgsDeHorarios): Promise<string>;
  listarCompromissos(args: ArgsDeCompromissos): Promise<string>;
  preparar(args: ArgsDePreparo): Promise<PreparoDaVoz | RecusaDaVoz>;
  executar(operacao: PreparoDaVoz["operacao"], args: Record<string, unknown>): Promise<string>;
}

export interface ContextoDaAgendaNaVoz {
  supabase: SupabaseClient;
  /** Da linha de `voice_calls` — a ÚNICA organização que esta ligação alcança. */
  organizationId: string;
  callId: string;
  /** A linha de `ai_agents` do agente de voz — o ATOR da escrita (timeline e auditoria). */
  agentId: string;
  /** Quem está sendo atendido. Sem contato não há para quem marcar. */
  contactId: string | null;
  /** The language of the call. `null`: not known, and the dates stay in the language of these phrases. */
  idioma: Idioma | null;
}

// ─── fala ────────────────────────────────────────────────────────────────────

/** "segunda-feira 10/11 às 14:00" → "segunda-feira, 10 de novembro, às 14 horas". */
export function falarQuando(quando: string): string {
  const m = /^(\S+) (\d{2})\/(\d{2}) às (\d{2}):(\d{2})$/.exec(quando.trim());
  if (!m) return quando.trim();
  const [, diaDaSemana, dia, mes, hora, minuto] = m;
  const horaFalada = minuto === "00" ? `${Number(hora)} horas` : `${Number(hora)} e ${Number(minuto)}`;
  return `${diaDaSemana}, ${Number(dia)} de ${MESES[Number(mes) - 1] ?? ""}, às ${horaFalada}`.replace(
    "de ,",
    "de",
  );
}

/** A hora de um `quando` — "14:00". Vazia quando o rótulo não é o esperado. */
function horaDoQuando(quando: string): string {
  const marca = quando.lastIndexOf(" às ");
  return marca === -1 ? "" : quando.slice(marca + 4).trim();
}

/** Aceita "14:00", "14h", "14h30", "9" — a fala vira esses formatos todos. */
export function normalizarHora(texto: string): string | null {
  const cru = texto.trim().toLowerCase().replace(/h/g, ":").replace(/:$/, "");
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(cru);
  if (!m) return null;
  const hora = Number(m[1]);
  const minuto = Number(m[2] ?? "00");
  if (hora > 23 || minuto > 59) return null;
  return `${String(hora).padStart(2, "0")}:${String(minuto).padStart(2, "0")}`;
}

/** No máximo DUAS frases — o que sai daqui é falado, não lido na tela. */
function duasFrases(texto: string): string {
  const frases = texto
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter((f) => f.length > 0);
  return frases.slice(0, 2).join(" ");
}

/** Lista falada: "a, b e c". */
function juntarFalado(itens: string[]): string {
  if (itens.length === 0) return "";
  if (itens.length === 1) return itens[0]!;
  return `${itens.slice(0, -1).join(", ")} e ${itens.at(-1)!}`;
}

function textoDe(valor: unknown): string {
  return typeof valor === "string" ? valor.trim() : "";
}

function listaDe<T>(valor: unknown): T[] {
  return Array.isArray(valor) ? (valor as T[]) : [];
}

// ─── why the diary did not answer ────────────────────────────────────────────

const OUTRO_SISTEMA = "Esse atendimento é marcado em outro sistema, e por esta ligação eu não consigo ver nem marcar horário.";
const DESATIVADO = "Esse atendimento não está sendo agendado no momento.";
const SEM_RESPONSAVEL = "Esse atendimento ainda não tem responsável definido, então não sei dizer se há vaga.";
const SEM_CONFIGURACAO = "A agenda desse atendimento não está configurada, então não sei dizer se há vaga.";
const COMPROMISSOS_FORA_DO_AR = "Não consegui consultar os seus compromissos agora.";

/**
 * The `motivo` of the shared tools, in words for a call. Their `mensagem` never leaves this file: it is
 * written for the written conversation, where the model can call the team and has other tools. A reason
 * that is not here says only that it did not work.
 */
const FALA_DO_MOTIVO: ReadonlyMap<string, string> = new Map([
  ["tipo_desconhecido", "Não encontrei esse atendimento na agenda. Qual atendimento você quer?"],
  ["tipo_desativado", DESATIVADO],
  ["agenda_tipo_desativado", DESATIVADO],
  ["tipo_de_sistema_externo", OUTRO_SISTEMA],
  ["agenda_tipo_de_sistema_externo", OUTRO_SISTEMA],
  ["amigo_context_required", OUTRO_SISTEMA],
  ["feegow_context_required", OUTRO_SISTEMA],
  ["agenda_amigo_context_required", OUTRO_SISTEMA],
  ["sem_responsavel", SEM_RESPONSAVEL],
  ["agenda_sem_responsavel", SEM_RESPONSAVEL],
  ["jornada_mal_configurada", SEM_CONFIGURACAO],
  ["agenda_disponibilidade_invalida", SEM_CONFIGURACAO],
  ["agenda_autoridade_externa", "Esse compromisso é cuidado em outro sistema, e por esta ligação eu não consigo mudar nada nele."],
  [
    "agenda_amigo_unconfirmed",
    "O outro sistema não confirmou, então não sei dizer se o horário ficou marcado. Para não marcar duas vezes, não posso tentar de novo nesta ligação.",
  ],
]);

/** "2031-01-09" → "9 de janeiro de 2031", in the language of the call. */
function falarData(dataCivil: string, idioma: Idioma | null): string {
  return new Intl.DateTimeFormat(idioma ?? "pt-BR", { dateStyle: "long", timeZone: "UTC" }).format(new Date(dataCivil));
}

/** Why there are no hours, when it is not for lack of room. `null`: the diary answered. */
function porQueSemHorarios(payload: PayloadDeHorarios, idioma: Idioma | null): string | null {
  const motivo = textoDe(payload.motivo);
  if (motivo === "data_no_passado") {
    const proxima = textoDe(payload.proxima_ocorrencia);
    return proxima === ""
      ? "Esse dia já passou. Qual é a data certa, com o ano?"
      : `Esse dia já passou. A próxima vez que ele chega é em ${falarData(proxima, idioma)}: é essa data que você quer?`;
  }
  if (motivo !== "") {
    return FALA_DO_MOTIVO.get(motivo) ?? "Não consegui consultar a agenda agora, então não sei dizer se há vaga.";
  }
  return payload.publicou_horarios === false ? "O atendente ainda não publicou os horários dele." : null;
}

const SEM_CONFIRMAR = "Não consegui confirmar a agenda, então não sei dizer se há vaga";
/** The reasons with which a service leaves out an hour because it could not read a calendar. */
const CALENDARIO_POR_LER: ReadonlySet<string> = new Set(["availability_unverified", "publication_unavailable"]);

/**
 * Whether what was asked for may be missing only because a calendar could not be read. A service tells
 * the reason of each hour, also for the days around the one asked for. A person's calendar that was not
 * read only leaves more hours in the list, so there an empty one is certain.
 */
function faltaConfirmar(payload: PayloadDeHorarios, dia?: string, hora?: string): boolean {
  if (payload.agenda_externa_nunca_lida !== true) return false;
  const doServico = listaDe<{ inicio: string; motivo?: string | null }>(payload.servico?.horarios);
  const fuso = textoDe(payload.fuso_da_regra);
  return doServico.some((h) => {
    const inicio = new Date(h.inicio);
    return (
      CALENDARIO_POR_LER.has(textoDe(h.motivo)) &&
      (!dia || diaLocalISO(inicio, fuso) === dia) &&
      (hora === undefined || horaDoQuando(rotuloLocal(inicio, fuso)) === hora)
    );
  });
}

// ─── tipos que as tools publicam ─────────────────────────────────────────────

interface TipoFalado {
  slug: string;
  nome: string;
  duracao_minutos?: number;
}

interface HorarioFalado {
  inicio: string;
  quando: string;
}

interface CompromissoFalado {
  id: string;
  titulo?: string;
  inicio: string;
  quando: string;
  situacao?: string;
  tipo?: { slug: string; nome: string } | null;
}

interface PayloadDeHorarios {
  horarios?: HorarioFalado[];
  motivo?: string;
  proxima_ocorrencia?: string;
  publicou_horarios?: boolean;
  /** The list was cut: an hour that is not in it may be free. */
  ha_mais?: boolean;
  /** Some calendar could not be read (see `faltaConfirmar`). */
  agenda_externa_nunca_lida?: boolean;
  fuso_da_regra?: string;
  servico?: { horarios?: unknown };
}

// ─── a ponte ─────────────────────────────────────────────────────────────────

export function montarAgendaDaVoz(entrada: ContextoDaAgendaNaVoz): AgendaDaVoz {
  /**
   * O contexto de TODA chamada de tool nasce daqui, e só daqui.
   *
   * `organizationId` e `contatoDoTurno` são da LIGAÇÃO; `supabase` é o admin
   * client do worker. Nenhum argumento vindo do modelo alcança estes campos —
   * é o que impede uma ligação de uma organização ler ou escrever na agenda de
   * outra. (`contatoDoTurno` faz `crm_list_appointments` recusar consulta de
   * outro contato sem que este arquivo repita a régua.)
   */
  function contextoDaTool(): McpContext {
    return {
      organizationId: entrada.organizationId,
      role: "ai_operator",
      // Mesma forma do turno de texto (`lib/agent-engine/edge/crm/mcp-tools.ts`):
      // o ator é o AGENTE, e `agent_id` é o que vai para a timeline com FK.
      actor: {
        type: "ai_agent",
        id: entrada.agentId,
        agent_id: entrada.agentId,
        role: "ai_operator",
      },
      // Ligação não tem token de API: vazio de propósito, e `auditMcpToolCall`
      // grava ausente (a coluna é uuid).
      apiTokenId: "",
      // A CHAMADA DE ORIGEM: vai como `request_id` na auditoria que o próprio
      // handler grava (`agenda.appointment_created` / `_rescheduled`).
      requestId: entrada.callId,
      supabase: entrada.supabase,
      ...(entrada.contactId ? { contatoDoTurno: entrada.contactId } : {}),
    };
  }

  /** Cache por LIGAÇÃO: o nome do tipo não muda no meio da conversa. */
  let tiposDaOrg: TipoFalado[] | null = null;

  async function tipos(): Promise<TipoFalado[]> {
    if (tiposDaOrg !== null) return tiposDaOrg;
    const r = (await crmListEventTypes.handler({}, contextoDaTool())) as {
      tipos?: TipoFalado[];
    };
    tiposDaOrg = listaDe<TipoFalado>(r.tipos);
    return tiposDaOrg;
  }

  async function nomeDoTipo(slug: string): Promise<string> {
    const achado = (await tipos()).find((t) => t.slug === slug);
    return achado?.nome ?? "";
  }

  async function horariosLivresDoPeriodo(
    tipo: string,
    args: { dia?: string; dias_a_frente?: number },
    limite?: number,
  ): Promise<PayloadDeHorarios> {
    return (await crmFindFreeSlots.handler(
      {
        event_type_slug: tipo,
        // `dia` sozinho recorta naquele dia civil; sem ele, a janela é relativa
        // (o modelo da voz NÃO sabe que dia é hoje — ver INSTRUCAO_AGENDA).
        ...(args.dia ? { dia: args.dia } : { dias_a_frente: args.dias_a_frente ?? DIAS_A_FRENTE_PADRAO }),
        ...(limite === undefined ? {} : { limite }),
      },
      contextoDaTool(),
    )) as PayloadDeHorarios;
  }

  /** Até 2 alternativas para oferecer quando o horário pedido não serve; `recusado` is not one of them. */
  function alternativasFaladas(payload: PayloadDeHorarios, recusado = ""): string {
    const opcoes = listaDe<HorarioFalado>(payload.horarios)
      .filter((h) => Date.parse(h.inicio) !== Date.parse(recusado))
      .slice(0, 2)
      .map((h) => falarQuando(h.quando));
    if (opcoes.length === 0) return "";
    return ` Tenho ${juntarFalado(opcoes)}.`;
  }

  /**
   * The free slot at `hora`, or what to say when there is none.
   *
   * The whole list is asked for: by default the shared tool gives the first hours of each day, and the
   * afternoon of a free day looked taken. Its ceiling of 50 is for what a model reads, and no model reads
   * this one. If it comes cut all the same, an hour that is missing is not said to be taken.
   */
  async function vagaNaHora(
    tipo: string,
    hora: string,
    args: { dia?: string; dias_a_frente?: number },
  ): Promise<HorarioFalado | RecusaDaVoz> {
    const payload = await horariosLivresDoPeriodo(tipo, args, Number.MAX_SAFE_INTEGER);
    const porque = porQueSemHorarios(payload, entrada.idioma);
    if (porque !== null) return { recusa: porque };
    const vaga = listaDe<HorarioFalado>(payload.horarios).find((h) => horaDoQuando(h.quando) === hora);
    if (vaga) return vaga;
    if (payload.ha_mais === true) {
      return {
        recusa: args.dia
          ? "Não consegui ver a agenda toda desse dia, então não sei dizer se há vaga nesse horário."
          : "Não consegui ver a agenda toda. Para que dia você quer esse horário?",
      };
    }
    const alternativas = alternativasFaladas(payload);
    if (faltaConfirmar(payload, args.dia, hora)) return { recusa: `${SEM_CONFIRMAR} nesse horário.${alternativas}` };
    if (alternativas === "" && faltaConfirmar(payload, args.dia)) {
      return {
        recusa: traduzir("Não tem vaga nesse horário, mas não consegui confirmar o resto da agenda.", entrada.idioma ?? "pt-BR"),
      };
    }
    return {
      recusa: duasFrases(
        alternativas === ""
          ? "Não tem vaga nesse horário. Quer que eu olhe outro dia?"
          : `Não tem vaga nesse horário.${alternativas}`,
      ),
    };
  }

  /** `null`: the list could not be read, which is not the same as having none. */
  async function compromissosFuturos(): Promise<CompromissoFalado[] | null> {
    const r = (await crmListAppointments.handler(
      { limite: 20 },
      contextoDaTool(),
    )) as { compromissos?: CompromissoFalado[]; motivo?: string };
    if (textoDe(r.motivo) !== "") return null;
    const agora = Date.now();
    return listaDe<CompromissoFalado>(r.compromissos)
      .filter((c) => {
        if (c.situacao !== "confirmed" && c.situacao !== "pending") return false;
        const inicio = new Date(c.inicio).getTime();
        return Number.isFinite(inicio) && inicio > agora;
      })
      .sort((a, b) => new Date(a.inicio).getTime() - new Date(b.inicio).getTime());
  }

  return {
    async listarTipos() {
      const r = (await crmListEventTypes.handler({}, contextoDaTool())) as {
        tipos?: TipoFalado[];
        motivo?: string;
      };
      if (textoDe(r.motivo) !== "") return "Não consegui consultar os atendimentos agora.";
      const lista = listaDe<TipoFalado>(r.tipos);
      if (lista.length === 0) return "Não encontrei os atendimentos cadastrados nesta empresa.";
      const falados = lista
        .slice(0, OPCOES_FALADAS)
        .map((t) =>
          t.duracao_minutos
            ? `${t.nome}, ${t.duracao_minutos} minutos`
            : t.nome,
        );
      return duasFrases(`Os atendimentos são: ${juntarFalado(falados)}. Qual deles você quer?`);
    },

    async horariosLivres(args) {
      const tipo = textoDe(args.tipo);
      if (tipo === "") return "Preciso saber qual atendimento você quer antes de olhar a agenda.";
      const payload = await horariosLivresDoPeriodo(tipo, args);
      const porque = porQueSemHorarios(payload, entrada.idioma);
      if (porque !== null) return porque;
      const horarios = listaDe<HorarioFalado>(payload.horarios);
      if (horarios.length === 0) {
        return faltaConfirmar(payload, args.dia)
          ? `${SEM_CONFIRMAR}.`
          : "Não achei horário livre nesse período. Quer que eu olhe outro dia?";
      }
      const falados = horarios.slice(0, OPCOES_FALADAS).map((h) => falarQuando(h.quando));
      return duasFrases(`Tenho ${juntarFalado(falados)}. Qual serve para você?`);
    },

    async listarCompromissos(args) {
      const r = (await crmListAppointments.handler(
        { limite: 20, ...(args.dia ? { dia: args.dia } : {}) },
        contextoDaTool(),
      )) as { compromissos?: CompromissoFalado[]; motivo?: string };
      if (textoDe(r.motivo) !== "") return COMPROMISSOS_FORA_DO_AR;
      const lista = listaDe<CompromissoFalado>(r.compromissos).filter(
        (c) => c.situacao !== "cancelled",
      );
      if (lista.length === 0) return "Não encontrei nenhum compromisso marcado no seu nome.";
      const primeiro = lista[0]!;
      const nome = primeiro.titulo || primeiro.tipo?.nome || "um compromisso";
      if (lista.length === 1) {
        return duasFrases(`Você tem ${nome} em ${falarQuando(primeiro.quando)}.`);
      }
      return duasFrases(
        `Você tem ${nome} em ${falarQuando(primeiro.quando)}, e mais ${lista.length - 1}. ` +
          "Quer remarcar algum deles?",
      );
    },

    async preparar(args) {
      if (!entrada.contactId) {
        return {
          recusa:
            "Não consigo marcar por esta ligação porque não identifiquei seu cadastro.",
        };
      }
      const hora = normalizarHora(textoDe(args.hora));
      if (hora === null) {
        return { recusa: "Não entendi a hora — pode repetir que horas você prefere?" };
      }

      if (args.remarcar === true) {
        const futuros = await compromissosFuturos();
        if (futuros === null) return { recusa: COMPROMISSOS_FORA_DO_AR };
        const atual = futuros[0];
        if (!atual) {
          return { recusa: "Não encontrei compromisso marcado no seu nome. Quer marcar um novo?" };
        }
        // Com dois ou mais, "o mais próximo" pode não ser o que a pessoa quer
        // mover — e ela ouviria o resumo de outro. Por telefone, a equipe decide.
        if (futuros.length > 1) {
          return {
            recusa:
              "Você tem mais de um compromisso marcado, e por esta ligação eu só consigo remarcar quando há um.",
          };
        }
        const tipoDoCompromisso = atual.tipo?.slug ?? "";
        if (tipoDoCompromisso === "") {
          return {
            recusa:
              "Não consegui identificar o tipo do seu compromisso para achar outro horário.",
          };
        }
        const escolhido = await vagaNaHora(tipoDoCompromisso, hora, args);
        if ("recusa" in escolhido) return escolhido;
        const nome = atual.tipo?.nome || (await nomeDoTipo(tipoDoCompromisso)) || "seu compromisso";
        return {
          operacao: "remarcar",
          // Só o que o handler precisa: a organização e o contato vêm da ligação.
          args: { appointment_id: atual.id, new_starts_at: escolhido.inicio },
          resumo: duasFrases(
            `Remarcar ${nome}, de ${falarQuando(atual.quando)} para ${falarQuando(escolhido.quando)}.`,
          ),
        };
      }

      const tipo = textoDe(args.tipo);
      if (tipo === "") {
        return { recusa: "Preciso saber qual atendimento você quer marcar." };
      }
      const escolhido = await vagaNaHora(tipo, hora, args);
      if ("recusa" in escolhido) return escolhido;
      const nome = (await nomeDoTipo(tipo)) || tipo;
      return {
        operacao: "marcar",
        args: { event_type_slug: tipo, starts_at: escolhido.inicio },
        resumo: duasFrases(`${nome}, ${falarQuando(escolhido.quando)}.`),
      };
    },

    async executar(operacao, args) {
      if (operacao === "marcar") {
        if (!entrada.contactId) {
          return "Não consigo marcar por esta ligação.";
        }
        // A validação é o schema da PRÓPRIA tool de texto: se um dia o contrato
        // dela mudar, quem quebra aqui é este ponto, não a agenda.
        const lido = z.object(crmBookAppointment.inputSchema).safeParse({
          ...args,
          contact_id: entrada.contactId,
        });
        if (!lido.success) {
          return "Não consegui concluir o agendamento.";
        }
        const r = (await escritaAuditada(crmBookAppointment, lido.data, "marcado")) as {
          marcado?: boolean;
          compromisso?: { quando?: string; title?: string };
          aguarda_confirmacao?: boolean;
          motivo?: string;
        };
        const quando = textoDe(r.compromisso?.quando);
        if (r.marcado === false || quando === "") {
          return await recusaDeEscrita(r, args, operacao);
        }
        if (r.aguarda_confirmacao === true) {
          return duasFrases(
            `Separei ${falarQuando(quando)} para você. O horário ficou reservado e a equipe confirma.`,
          );
        }
        return duasFrases(`Pronto: marquei ${falarQuando(quando)}.`);
      }

      const lido = z.object(crmRescheduleAppointment.inputSchema).safeParse(args);
      if (!lido.success) {
        return "Não consegui concluir a remarcação.";
      }
      const r = (await escritaAuditada(crmRescheduleAppointment, lido.data, "remarcado")) as {
        remarcado?: boolean;
        compromisso?: { quando?: string };
        motivo?: string;
      };
      const quando = textoDe(r.compromisso?.quando);
      if (r.remarcado === false || quando === "") {
        return await recusaDeEscrita(r, args, operacao);
      }
      return duasFrases(`Pronto: remarquei para ${falarQuando(quando)}.`);
    },
  };

  /**
   * A escrita, com o MESMO rastro que o turno de texto deixa (`mcp.tool_called`
   * de `wrapMcpTool`), que esta ponte pula ao chamar o handler direto: ator = o
   * agente de voz, `voice_call_id` = a ligação de onde veio. Recusa do handler
   * (`{ marcado: false, motivo }`) entra como recusa, não como sucesso.
   */
  async function escritaAuditada<I>(
    def: { name: string; handler: (input: I, ctx: McpContext) => Promise<unknown> },
    input: I,
    chaveDoEfeito: "marcado" | "remarcado",
  ): Promise<unknown> {
    const ctx = contextoDaTool();
    const inicio = Date.now();
    const rastro = { ctx, toolName: def.name, args: input as Record<string, unknown>, chamadaDeVoz: entrada.callId };
    try {
      const r = (await def.handler(input, ctx)) as Record<string, unknown>;
      const motivo = textoDe(r[chaveDoEfeito] === false ? r.motivo : undefined);
      void auditMcpToolCall({
        ...rastro,
        durationMs: Date.now() - inicio,
        success: r[chaveDoEfeito] !== false,
        ...(r[chaveDoEfeito] === false ? { desfecho: "recusa" as const, ...(motivo ? { motivo } : {}) } : {}),
      });
      return r;
    } catch (err) {
      void auditMcpToolCall({
        ...rastro,
        durationMs: Date.now() - inicio,
        success: false,
        errorMessage: err instanceof Error ? err.message : "unknown_error",
      });
      throw err;
    }
  }

  /**
   * Recusa de ESCRITA: a mensagem do handler vem com instrução de modelo
   * ("chame `crm_find_free_slots`") e manda chamar a equipe, por isso não é
   * falada (ver `FALA_DO_MOTIVO`). Quando o motivo é choque de horário, a fala
   * certa é oferecer alternativas — nunca repetir o horário que acabou de ser
   * recusado.
   */
  async function recusaDeEscrita(
    r: { motivo?: string },
    args: Record<string, unknown>,
    operacao: PreparoDaVoz["operacao"],
  ): Promise<string> {
    const motivo = textoDe(r.motivo);
    const choqueDeHorario =
      motivo === "agenda_horario_indisponivel" ||
      motivo === "agenda_fora_da_jornada" ||
      Object.hasOwn(MOTIVOS_DO_SERVICO, motivo);
    if (choqueDeHorario) {
      const tipo =
        operacao === "marcar"
          ? textoDe(args.event_type_slug)
          : (await compromissosFuturos())?.[0]?.tipo?.slug ?? "";
      if (tipo !== "") {
        const payload = await horariosLivresDoPeriodo(tipo, {});
        const recusado = textoDe(operacao === "marcar" ? args.starts_at : args.new_starts_at);
        const alternativas = alternativasFaladas(payload, recusado);
        if (alternativas !== "") return duasFrases(`Não deu para confirmar esse horário.${alternativas}`);
      }
      return "Não deu para confirmar esse horário. Quer que eu olhe outro dia?";
    }
    return (
      FALA_DO_MOTIVO.get(motivo) ??
      (operacao === "marcar" ? "Não consegui concluir o agendamento." : "Não consegui concluir a remarcação.")
    );
  }
}
