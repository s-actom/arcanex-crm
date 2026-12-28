/**
 * A FRASE QUE O CLIENTE LÊ QUANDO A IA SAI DE CAMPO.
 *
 * ## O defeito que este arquivo existe para consertar
 *
 * O sistema tem duas passagens para humano, escritas por times diferentes e em
 * mundos diferentes — `performHumanHandoff` (motor, `pg`) e `triggerHandoff`
 * (CRM, `supabase-js`). As duas fazem a mesma coisa bem: silenciam o automático,
 * devolvem a conversa à fila e abrem o aviso na Central. E as duas fazem a mesma
 * coisa errada: **não dizem nada a quem está do outro lado**.
 *
 * Medido em produção em 2026-08-26, duas conversas reais na mesma hora:
 *
 *   - conversa `b934ba2d` — o cliente disse que não conseguia acessar um curso; o
 *     agente respondeu e PERGUNTOU o e-mail dele. Entre a pergunta e a resposta,
 *     o worker de sentimento disparou `triggerHandoff('low_sentiment')`. O cliente
 *     mandou o e-mail às 14:51:2x e o turno foi pulado ("lead em handoff humano").
 *     Ele respondeu uma pergunta da própria IA para o vazio.
 *   - conversa `cdd9cbd8` — o cliente escreveu "preciso de falar com atendente".
 *     A detecção determinística casou, `performHumanHandoff` rodou e o turno deu
 *     `return` com o comentário "bot silencia: sem modelo, sem envio neste turno".
 *     Silêncio absoluto.
 *
 * Do lado de fora as duas são a mesma coisa: a pessoa falou e ninguém respondeu.
 * O invariante 4 da doutrina do Sistema Vivo — nenhuma demanda sem próximo passo —
 * vale para o SISTEMA e valia; o que faltava era ele valer para a PESSOA.
 *
 * ## Por que o texto mora aqui, e sozinho
 *
 * Porque são dois emissores e um texto. Deixar cada mundo escrever a própria
 * frase é como as sete leituras de "quem manda na conversa" divergiram
 * (`lib/inbox/comando-da-conversa.ts`): dois lugares, duas redações, e a segunda
 * envelhece calada. Aqui a função é PURA — comparar frase é barato, comparar
 * linha de banco é caro — e cada mundo só a chama.
 *
 * ## Por que o texto muda com o MOTIVO
 *
 * "Vou chamar um atendente" está certo para quem pediu atendente e está ERRADO
 * para quem pediu para parar de receber mensagem. O motivo já viaja até aqui
 * (`conversations.last_handoff_reason`), então a frase o respeita em vez de
 * escolher um genérico que serve mal aos dois.
 *
 * ## Por que o texto muda com a DISPONIBILIDADE
 *
 * Mesma razão de `fraseDeExpectativa` em `./disponibilidade.ts`, e a mesma
 * fonte: prometer "alguém já vai te atender" para uma conta que não tem NINGUÉM
 * configurado é a pior primeira impressão possível num produto self-host, e é o
 * estado real de toda instalação recém-feita. A diferença é o destinatário —
 * lá a frase é INSTRUÇÃO ao modelo, aqui é FALA ao cliente.
 */

import { createHash } from "node:crypto";

import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";

import { normalizarFraseDoAviso } from "./frase-do-aviso-configurada";
import type { QuemPodeAssumir } from "./disponibilidade";

/**
 * Por que a IA está saindo de campo. É o mesmo vocabulário de
 * `conversations.last_handoff_reason` — `HandoffReason` do orquestrador do CRM e
 * o `reason` que o motor grava —, reduzido ao que MUDA A FRASE.
 *
 * `outro` não é preguiça: os motivos são vocabulário aberto (o atendente escreve
 * texto livre ao escalar um caso), e um mapa exaustivo obrigaria este arquivo a
 * conhecer cada motivo novo para não quebrar. O default é a frase honesta e
 * genérica — nunca o silêncio.
 */
export type MotivoDoAviso =
  /** O cliente pediu uma pessoa, com todas as letras. */
  | "pediu_humano"
  /** O cliente pediu para parar de receber mensagens, com todas as letras: a mensagem bloqueia. */
  | "pedido_de_saida"
  /** It may be a request to stop, or only a limit: a person reads it, and nothing is promised. */
  | "suspeita_de_opt_out"
  /** O teto de gasto com IA parou o atendimento automático. */
  | "orcamento_de_ia"
  /** O teto de respostas da IA para visitante anônimo parou o atendimento automático. */
  | "teto_do_visitante_anonimo"
  /** O sistema decidiu escalar (sentimento, baixa confiança, etapa, termo jurídico…). */
  | "outro";

/**
 * Traduz o `last_handoff_reason` gravado no banco para o motivo que muda a frase.
 * Aceita `string` porque a coluna é vocabulário ABERTO — ver `MotivoDoAviso`.
 *
 * ⚠️ **Só `requested_human` vira `pediu_humano`, e isso é a régua (#3310).** Todo
 * o resto — a escalação que o PRÓPRIO agente decidiu (`low_confidence`,
 * `critical_stage`, `caso_escalado`…), o teto de gasto, o sentimento, um motivo
 * novo que ninguém mapeou — cai em `outro`, a frase genérica e honesta
 * ("Esse caso é melhor resolvido por uma pessoa"). Inventar um pedido do cliente
 * na abertura é o defeito que a issue mediu: quem só perguntou do check-in
 * recebia "Sem problema. Acabei de acionar uma pessoa do time", resposta a um
 * pedido que ele não fez. Por isso o mapeamento NÃO adivinha: ele depende de o
 * código do pedido chegar de fato até aqui (ver `motivoCodigoDoTexto`).
 */
export function motivoDoAviso(reason: string): MotivoDoAviso {
  if (reason === "requested_human") return "pediu_humano";
  if (reason === "suspected_optout") return "suspeita_de_opt_out";
  if (reason === "orcamento_de_ia") return "orcamento_de_ia";
  if (reason === "teto_do_visitante_anonimo") return "teto_do_visitante_anonimo";
  return "outro";
}

/**
 * Quem recebe a conversa quando ela troca de mãos (#5328).
 *
 * A distinção é um PARÂMETRO, nunca uma leitura do texto: quem sabe o destino é
 * quem está passando a conversa, e adivinhar por palavra ("pessoa", "time") é
 * como o aviso de humano acabou saindo numa troca entre dois agentes de IA.
 */
export type DestinoDaTroca = "humano" | "agente_de_ia";

/**
 * A troca merece aviso ao cliente? SÓ quando ele passa a falar com uma PESSOA.
 *
 * Entre dois agentes de IA do mesmo número nada muda para o cliente: ele
 * continua sendo atendido pelo mesmo WhatsApp, segundos depois. Anunciar
 * "vou te passar para quem cuida desse assunto" ali promete uma transferência
 * para gente que não vai acontecer — e o cliente descobre isso na pergunta
 * seguinte do outro agente (#5328, medido em 26/11/2026).
 *
 * A frase de passagem para humano NÃO sai do catálogo por causa disto: ela
 * continua em `textoDoAviso` e continua sendo enviada quando o destino é
 * `humano`; o que muda é só a troca IA→IA deixar de pedir o anúncio.
 */
export function trocaPedeAvisoAoCliente(destino: DestinoDaTroca): boolean {
  return destino === "humano";
}

/**
 * ═══ POR QUE HÁ VARIANTES, E POR QUE ELAS SÃO SORTEADAS PELO LEAD ═══
 *
 * Porque um texto FIXO se veta sozinho. O `spinningGate` da cadeia de envio
 * (`lib/agent-engine/spinning/engine.ts`) conta quantas das últimas 20 mensagens
 * DAQUELE NÚMERO são idênticas ou quase (Jaccard ≥ 0,8) à candidata, e veta a
 * partir da terceira (`SPINNING_DEFAULTS.repetitionThreshold = 2`). A janela é
 * por `(organization_id, channel_session_id)` — ou seja, CRUZA leads. Numa
 * central com movimento, o terceiro cliente a pedir um atendente receberia
 * exatamente o silêncio que este arquivo existe para acabar, e pelo guardrail
 * que existe para proteger o número.
 *
 * A saída é a mesma que a re-entrada determinística já usa
 * (`pickReentryVariant`): variante escolhida por hash do lead. Mesmo lead ⇒
 * sempre a mesma frase (nada de o cliente ver a redação mudar entre tentativas
 * do mesmo job); leads diferentes ⇒ frases diferentes. Sem estado, sem relógio.
 *
 * As variantes NÃO são a mesma frase com sinônimos: um "spin" superficial não
 * baixa o Jaccard, e o gate o pega igual. `tests/unit/aviso-ao-lead.test.ts`
 * mede a similaridade entre TODOS os pares com a função REAL do gate — é ela
 * que diz se as variantes são de verdade, não a nossa impressão ao lê-las.
 */

/** The doubt has a text of its own, with no closing: `READ_BY_A_PERSON`. */
type MotivoComAbertura = Exclude<MotivoDoAviso, "suspeita_de_opt_out">;

/** Aberturas por motivo. O índice sai do hash do lead — ver o bloco acima. */
const ABERTURAS: Record<MotivoComAbertura, readonly string[]> = {
  // Quem pediu para parar não quer ouvir sobre atendente. Confirma o que ele
  // pediu, diz que uma pessoa vai conferir, e para. Responder ao pedido de
  // parada é padrão de mensageria (a confirmação de opt-out), não insistência.
  pedido_de_saida: [
    "Entendi. Vou parar de te enviar mensagens automáticas por aqui.",
    "Certo, anotado: não mando mais nada automático para este número.",
    "Ok! Encerro os envios automáticos deste canal agora mesmo.",
  ],
  pediu_humano: [
    "Claro! Já estou chamando alguém da equipe para falar com você.",
    "Sem problema. Acabei de acionar uma pessoa do time para continuar daqui.",
    "Perfeito. Passei sua conversa para um atendente humano agora.",
  ],
  orcamento_de_ia: [
    "Vou passar seu atendimento para uma pessoa da equipe.",
    "A partir daqui quem continua com você é alguém do time.",
    "Estou transferindo esta conversa para um atendente humano.",
  ],
  teto_do_visitante_anonimo: [
    "Para continuar, deixe aqui seu telefone ou e-mail, e uma pessoa da equipe segue com você.",
    "Me passa seu telefone ou e-mail? Assim alguém da equipe continua o seu atendimento.",
    "Daqui em diante quem continua é a equipe. Deixe seu telefone ou e-mail para falarem com você.",
  ],
  outro: [
    "Esse caso é melhor resolvido por uma pessoa. Já acionei o time.",
    "Deixei isso com uma pessoa da equipe, que continua daqui.",
    "Vou pedir ajuda de alguém da equipe para cuidar disso com você.",
  ],
};

/** Fechos por estado da equipe. Mesmo sorteio, mesma razão. */
const FECHOS = {
  /** Ninguém configurado, ou leitura falhou: NADA de prazo. */
  sem_equipe: [
    "Seu pedido ficou registrado e a equipe responde assim que possível.",
    "Deixei tudo anotado; retornamos para você assim que der.",
    "Já registrei aqui, e alguém te responde na primeira oportunidade.",
  ],
  /** Tem equipe, ninguém elegível agora: nada de prazo curto. */
  fora_de_expediente: [
    "No momento ninguém está disponível, mas seu pedido ficou registrado.",
    "Agora não tem ninguém livre; deixei sua solicitação anotada para o time.",
    "Não há atendente disponível neste instante; sua conversa entrou na fila.",
  ],
  /** Há gente elegível: pode convidar a aguardar. */
  com_equipe: [
    "É só aguardar um instante aqui na conversa.",
    "Fica por aqui que já te respondem.",
    "Aguarde só um momento nesta conversa, por favor.",
  ],
} as const;

/**
 * OS MESMOS avisos em espanhol. O cliente lê a frase no idioma da ORGANIZAÇÃO
 * (`organizations.locale`) — a conversa com ele acontece nesse idioma, e um
 * aviso em português no meio de uma venda em espanhol é a própria prova de que
 * ali tem um robô. Medido numa loja em espanhol (26/09/2026): o cliente irritado
 * recebeu "Esse caso é melhor resolvido por uma pessoa…" no meio do pedido.
 *
 * Espanhol NEUTRO (tú, sem voseo): este texto serve a toda organização em `es`.
 * "Consulta", e não "pedido": numa loja, "pedido" é a compra.
 */
const ABERTURAS_ES: Record<MotivoComAbertura, readonly string[]> = {
  pedido_de_saida: [
    "Entendido. Dejo de enviarte mensajes automáticos por aquí.",
    "Listo, anotado: no se envían más mensajes automáticos a este número.",
    "¡Ok! Detengo ahora mismo los envíos automáticos de este canal.",
  ],
  pediu_humano: [
    "¡Claro! Ya estoy llamando a alguien del equipo para que siga contigo.",
    "Sin problema: acabo de avisar a una persona del equipo para que continúe desde aquí.",
    "Perfecto. Pasé tu conversación a una persona del equipo.",
  ],
  orcamento_de_ia: [
    "Voy a pasar tu atención a una persona del equipo.",
    "A partir de aquí te atiende alguien del equipo.",
    "Estoy transfiriendo esta conversación a una persona del equipo.",
  ],
  teto_do_visitante_anonimo: [
    "Para continuar, déjame aquí tu teléfono o correo, y una persona del equipo sigue contigo.",
    "¿Me dejas tu teléfono o correo? Así alguien del equipo continúa tu atención.",
    "Desde aquí sigue el equipo. Deja tu teléfono o correo para que te contacten.",
  ],
  outro: [
    "Esto lo resuelve mejor una persona del equipo. Ya les avisé.",
    "Ya le pedí a alguien del equipo que lo vea contigo.",
    "Voy a pedir ayuda a alguien del equipo para que lo vea contigo.",
  ],
};

const FECHOS_ES = {
  sem_equipe: [
    "Tu consulta quedó registrada y el equipo te responde lo antes posible.",
    "Dejé todo anotado; te respondemos apenas podamos.",
    "Ya quedó registrado, y alguien te responde en la primera oportunidad.",
  ],
  fora_de_expediente: [
    "En este momento no hay nadie disponible, pero tu consulta quedó registrada.",
    "Ahora no hay nadie libre; dejé tu consulta anotada para el equipo.",
    "No hay una persona disponible en este instante: tu conversación quedó en la cola.",
  ],
  com_equipe: [
    "Solo espera un momento aquí en la conversación.",
    "Quédate por aquí, que ya te responden.",
    "Espera un momento en esta conversación, por favor.",
  ],
} as const;

/**
 * OS MESMOS avisos em turco, pela mesma razão do espanhol: o cliente de uma
 * organização em `tr` conversa em turco, e o aviso em português no meio da
 * conversa denuncia o robô.
 *
 * Tratamento por "siz" (o formal), que é o de uma empresa com o cliente. Frases
 * curtas, sem prazo: o fecho promete o mesmo que o português, e nada além.
 */
const ABERTURAS_TR: Record<MotivoComAbertura, readonly string[]> = {
  pedido_de_saida: [
    "Anladım. Buradan size otomatik mesaj göndermeyi bırakıyorum.",
    "Tamam, not ettim: bu numaraya artık otomatik mesaj gönderilmeyecek.",
    "Peki! Bu kanaldaki otomatik gönderimleri hemen durduruyorum.",
  ],
  pediu_humano: [
    "Tabii! Sizinle görüşmesi için ekibimizden birini çağırıyorum.",
    "Sorun değil. Buradan devam etmesi için ekipten birine haber verdim.",
    "Elbette. Konuşmanızı şimdi ekibimizden bir çalışana aktardım.",
  ],
  orcamento_de_ia: [
    "Görüşmenizi ekibimizden birine aktarıyorum.",
    "Bundan sonra sizinle ekibimizden biri ilgilenecek.",
    "Bu konuşmayı ekibimizden bir çalışana aktarıyorum.",
  ],
  teto_do_visitante_anonimo: [
    "Devam edebilmemiz için telefonunuzu veya e-postanızı buraya bırakın; ekibimizden biri sizinle ilgilenecek.",
    "Telefonunuzu veya e-postanızı paylaşır mısınız? Böylece ekibimizden biri görüşmeyi sürdürür.",
    "Bundan sonra ekibimiz devam edecek. Size ulaşabilmeleri için telefonunuzu veya e-postanızı bırakın.",
  ],
  outro: [
    "Bu konuyu bir çalışanımız daha iyi çözer. Ekibe haber verdim.",
    "Bunu ekibimizden birinin sizinle birlikte görmesini rica ettim.",
    "Bu konuda sizinle ilgilenmesi için ekipten birinden yardım istiyorum.",
  ],
};

const FECHOS_TR = {
  sem_equipe: [
    "Talebiniz kaydedildi, ekibimiz en kısa sürede yanıt verecek.",
    "Her şeyi not ettim; size en kısa zamanda dönüş yapacağız.",
    "Kaydınızı aldım, ilk fırsatta biri size yanıt verecek.",
  ],
  fora_de_expediente: [
    "Şu anda müsait kimse yok, ancak talebiniz kaydedildi.",
    "Şu an boşta kimse yok; talebinizi ekip için not ettim.",
    "Şu anda müsait bir çalışan yok; konuşmanız sıraya alındı.",
  ],
  com_equipe: [
    "Konuşmada kısa bir süre beklemeniz yeterli.",
    "Burada kalın, birazdan size yanıt verilecek.",
    "Lütfen bu konuşmada biraz bekleyin.",
  ],
} as const;

/**
 * OS MESMOS avisos em francês, pela mesma razão do espanhol e do turco. Tratamento
 * por "vous", que é o de uma empresa com o cliente, e sem prazo: o fecho promete o
 * mesmo que o português, e nada além.
 */
const ABERTURAS_FR: Record<MotivoComAbertura, readonly string[]> = {
  pedido_de_saida: [
    "Compris. J'arrête de vous envoyer des messages automatiques ici.",
    "C'est noté : plus aucun message automatique ne sera envoyé à ce numéro.",
    "D'accord ! J'arrête immédiatement les envois automatiques sur ce canal.",
  ],
  pediu_humano: [
    "Bien sûr ! J'appelle quelqu'un de l'équipe pour vous répondre.",
    "Pas de problème. Je viens de prévenir une personne de l'équipe pour prendre la suite.",
    "Très bien. Je viens de transmettre votre conversation à une personne de l'équipe.",
  ],
  orcamento_de_ia: [
    "Je vais transmettre votre conversation à une personne de l'équipe.",
    "À partir de maintenant, c'est quelqu'un de l'équipe qui vous répond.",
    "Je transfère cette conversation à une personne de l'équipe.",
  ],
  teto_do_visitante_anonimo: [
    "Pour continuer, laissez ici votre téléphone ou votre e-mail, et une personne de l'équipe prendra la suite.",
    "Pouvez-vous me laisser votre téléphone ou votre e-mail ? Quelqu'un de l'équipe pourra ainsi continuer avec vous.",
    "L'équipe prend maintenant la suite. Laissez votre téléphone ou votre e-mail pour qu'elle puisse vous joindre.",
  ],
  outro: [
    "Une personne de l'équipe pourra mieux vous aider. Je l'ai déjà prévenue.",
    "J'ai confié votre demande à une personne de l'équipe, qui prend la suite.",
    "Je vais demander à quelqu'un de l'équipe de s'en occuper avec vous.",
  ],
};

const FECHOS_FR = {
  sem_equipe: [
    "Votre demande est enregistrée et l'équipe vous répondra dès que possible.",
    "J'ai tout noté ; nous revenons vers vous dès que nous le pouvons.",
    "C'est bien enregistré, et quelqu'un vous répondra à la première occasion.",
  ],
  fora_de_expediente: [
    "Personne n'est disponible pour le moment, mais votre demande est enregistrée.",
    "Personne n'est libre en ce moment ; j'ai noté votre demande pour l'équipe.",
    "Aucune personne n'est disponible à cet instant ; votre conversation est dans la file d'attente.",
  ],
  com_equipe: [
    "Patientez simplement un instant dans cette conversation.",
    "Restez ici, on vous répond bientôt.",
    "Merci de patienter un moment dans cette conversation.",
  ],
} as const;

/**
 * OS MESMOS avisos em português europeu. Tratamento na terceira pessoa ("lhe",
 * "consigo"), que é o de uma empresa com o cliente, e vocabulário de Portugal.
 */
const ABERTURAS_PT_PT: Record<MotivoComAbertura, readonly string[]> = {
  pedido_de_saida: [
    "Entendido. Deixo de lhe enviar mensagens automáticas por aqui.",
    "Certo, fica anotado: este número não recebe mais mensagens automáticas.",
    "Muito bem! Termino agora mesmo os envios automáticos neste canal.",
  ],
  pediu_humano: [
    "Claro! Estou já a chamar alguém da equipa para falar consigo.",
    "Sem problema. Acabei de avisar uma pessoa da equipa, que continua a partir daqui.",
    "Com certeza. Passei agora a sua conversa a um colega.",
  ],
  orcamento_de_ia: [
    "Vou passar o seu atendimento a uma pessoa da equipa.",
    "A partir daqui, quem continua consigo é um colega.",
    "Estou a transferir esta conversa para alguém da equipa.",
  ],
  teto_do_visitante_anonimo: [
    "Para continuar, deixe aqui o seu telefone ou e-mail, e uma pessoa da equipa segue consigo.",
    "Pode indicar-me o seu telefone ou e-mail? Assim um colega continua o seu atendimento.",
    "Daqui em diante quem continua é a equipa. Deixe o seu telefone ou e-mail para o contacto.",
  ],
  outro: [
    "Este assunto resolve-se melhor com uma pessoa. Já avisei a equipa.",
    "Deixei isto com um colega, que continua a partir daqui.",
    "Vou pedir a alguém da equipa que trate disto consigo.",
  ],
};

const FECHOS_PT_PT = {
  sem_equipe: [
    "O seu pedido ficou registado e a equipa responde assim que possível.",
    "Deixei tudo anotado; voltamos ao contacto logo que pudermos.",
    "Já tomei nota, e alguém lhe responde na primeira oportunidade.",
  ],
  fora_de_expediente: [
    "De momento não há ninguém disponível, mas o seu pedido ficou registado.",
    "Agora não está ninguém livre; deixei o seu pedido anotado para a equipa.",
    "Neste instante os colegas estão ocupados; a sua conversa ficou em fila de espera.",
  ],
  com_equipe: [
    "Basta aguardar um momento nesta conversa.",
    "Fique por aqui, que já lhe respondem.",
    "Espere só um instante, por favor.",
  ],
} as const;

/** OS MESMOS avisos em inglês, sem prazo: prometem o mesmo que o português, e nada além. */
const ABERTURAS_EN: Record<MotivoComAbertura, readonly string[]> = {
  pedido_de_saida: [
    "Understood. I'll stop sending you automated messages here.",
    "Got it, noted: no more automated messages will go to this number.",
    "Okay! I'm ending the automated messages on this channel right now.",
  ],
  pediu_humano: [
    "Of course! I'm calling someone from the team to talk to you.",
    "No problem. I've just let a colleague know, and they will continue from here.",
    "Sure. I've passed your conversation to a member of our staff.",
  ],
  orcamento_de_ia: [
    "I'm going to pass your conversation to someone on the team.",
    "From here on, a colleague will be helping you.",
    "This chat is being transferred to a member of our staff.",
  ],
  teto_do_visitante_anonimo: [
    "To continue, leave your phone number or email here and someone on the team will follow up with you.",
    "Could you share your phone number or email? That way a colleague can carry on helping you.",
    "Our team takes over from here. Leave a phone number or email so they can reach you.",
  ],
  outro: [
    "A person can sort this out better. I've already told the team.",
    "I've left this with a colleague, who will take it from here.",
    "I'm going to ask someone on the team to look into this with you.",
  ],
};

const FECHOS_EN = {
  sem_equipe: [
    "Your request has been saved and the team will reply as soon as possible.",
    "I've noted everything down; we'll get back to you when we can.",
    "It's on record, and somebody will answer you at the first opportunity.",
  ],
  fora_de_expediente: [
    "Nobody is available right now, but your request has been saved.",
    "There's no one free at the moment; I've left the team a note about it.",
    "Our staff can't answer just yet; your conversation is in the queue.",
  ],
  com_equipe: [
    "Just wait a moment here in the chat.",
    "Stay right here, you'll get a reply shortly.",
    "Please hold on for a little while.",
  ],
} as const;

/** OS MESMOS avisos em chinês simplificado, com o tratamento formal ("您"). */
const ABERTURAS_ZH: Record<MotivoComAbertura, readonly string[]> = {
  pedido_de_saida: [
    "明白了。我不会再在这里给您发送自动消息。",
    "好的，已经记下：这个号码不会再收到自动消息。",
    "没问题！我现在就停止这个渠道的自动发送。",
  ],
  pediu_humano: [
    "当然可以！我正在请团队的同事来和您沟通。",
    "没问题。我刚刚通知了工作人员，由他们接着为您服务。",
    "好的，您的对话现在已经转给人工客服。",
  ],
  orcamento_de_ia: [
    "我会把您的对话转给团队的同事。",
    "接下来由我们的工作人员为您服务。",
    "正在把这个对话转给人工客服。",
  ],
  teto_do_visitante_anonimo: [
    "要继续的话，请在这里留下您的电话或邮箱，团队的同事会接着为您服务。",
    "方便留一下您的电话或邮箱吗？这样我们的工作人员就能继续跟进。",
    "接下来由团队为您服务。请留下电话或邮箱，方便他们联系您。",
  ],
  outro: [
    "这件事由同事来处理会更合适，我已经通知了团队。",
    "我已经把这件事交给工作人员，由他们接着处理。",
    "我会请团队的同事来和您一起处理这件事。",
  ],
};

const FECHOS_ZH = {
  sem_equipe: [
    "您的请求已经登记，团队会尽快回复您。",
    "内容我都记下了，我们会尽早与您联系。",
    "已经登记好了，一有机会就会有人回复您。",
  ],
  fora_de_expediente: [
    "目前没有人在线，不过您的请求已经登记。",
    "现在暂时没有同事有空，我已经为团队记下您的请求。",
    "此刻没有客服可以接待，您的对话已经进入排队。",
  ],
  com_equipe: [
    "请在这个对话里稍等片刻。",
    "请不要离开，很快就会有人回复您。",
    "麻烦您在这里等一下。",
  ],
} as const;

/**
 * "Do not call me in the morning, only after 6 pm" is no request to leave, so the answer to a
 * doubt promises nothing: neither that the messages stop, nor when somebody answers.
 */
const ABERTURAS_NL: Record<MotivoComAbertura, readonly string[]> = {
  pedido_de_saida: [
    "Begrepen. Ik stuur u hier geen automatische berichten meer.",
    "Genoteerd. Vanaf nu ontvangt u op dit nummer geen automatische berichten meer.",
    "In orde. Ik stop meteen met automatische berichten via dit kanaal.",
  ],
  pediu_humano: [
    "Natuurlijk. Ik haal er een collega bij om u te helpen.",
    "Geen probleem. Ik heb een collega gevraagd het gesprek over te nemen.",
    "Ik heb uw gesprek doorgestuurd naar een collega.",
  ],
  orcamento_de_ia: [
    "Ik draag uw gesprek over aan een collega.",
    "Een collega neemt het gesprek nu over.",
    "Ik stuur dit gesprek door naar ons team.",
  ],
  teto_do_visitante_anonimo: [
    "Laat uw telefoonnummer of e-mailadres achter. Een collega helpt u dan verder.",
    "Kunt u uw telefoonnummer of e-mailadres doorgeven? Dan kan een collega contact met u opnemen.",
    "Ons team neemt het over. Laat uw telefoonnummer of e-mailadres achter, zodat we u kunnen bereiken.",
  ],
  outro: [
    "Een collega kan u beter helpen. Ik heb die al ingelicht.",
    "Ik heb uw vraag doorgegeven aan een collega, die u verder helpt.",
    "Ik vraag een collega om u hiermee te helpen.",
  ],
};

const FECHOS_NL = {
  sem_equipe: [
    "Uw vraag is genoteerd. Ons team reageert zodra dat kan.",
    "Alles staat genoteerd. We nemen contact met u op zodra dat kan.",
    "Uw bericht is opgeslagen. U krijgt antwoord zodra iemand u kan helpen.",
  ],
  fora_de_expediente: [
    "Er is op dit moment niemand beschikbaar. Uw vraag is wel genoteerd.",
    "Er is nu geen collega beschikbaar. Uw vraag staat genoteerd voor het team.",
    "Op dit moment is niemand beschikbaar. Uw gesprek staat in de wachtrij.",
  ],
  com_equipe: [
    "Blijft u nog even in dit gesprek.",
    "Blijft u hier. U krijgt zo een reactie.",
    "Wilt u even wachten in dit gesprek?",
  ],
} as const;

const READ_BY_A_PERSON = {
  pt: [
    "Recebi sua mensagem. Uma pessoa da equipe vai ler.",
    "Obrigado pela mensagem. Alguém da equipe vai ler o que você escreveu.",
    "Sua mensagem chegou e vai ser lida por uma pessoa da equipe.",
  ],
  "pt-pt": [
    "Recebi a sua mensagem. Uma pessoa da equipa vai lê-la.",
    "Obrigado pela mensagem. Alguém da equipa vai ler o que escreveu.",
    "A sua mensagem chegou e vai ser lida por uma pessoa da equipa.",
  ],
  en: [
    "I got your message. Someone on the team will read it.",
    "Thanks for your message. A person on the team will read what you wrote.",
    "Your message has arrived, and a member of the team will read it.",
  ],
  es: [
    "Recibí tu mensaje. Una persona del equipo lo va a leer.",
    "Gracias por escribir. Alguien del equipo leerá lo que escribiste.",
    "Tu mensaje llegó y lo leerá una persona del equipo.",
  ],
  fr: [
    "J'ai bien reçu votre message. Une personne de l'équipe va le lire.",
    "Merci pour votre message. Quelqu'un de l'équipe lira ce que vous avez écrit.",
    "Votre message est bien arrivé et sera lu par une personne de l'équipe.",
  ],
  nl: [
    "Ik heb uw bericht ontvangen. Een collega leest het.",
    "Bedankt voor uw bericht. Iemand van ons team leest wat u hebt geschreven.",
    "Uw bericht is goed aangekomen. Een collega leest het.",
  ],
  tr: [
    "Mesajınızı aldım. Ekibimizden biri okuyacak.",
    "Mesajınız için teşekkürler. Yazdıklarınızı ekibimizden bir kişi okuyacak.",
    "Mesajınız ulaştı; onu ekibimizden bir çalışan okuyacak.",
  ],
  zh: [
    "您的消息已经收到，我们团队会有专人来阅读。",
    "谢谢您的留言，团队里的一位同事会阅读您写的内容。",
    "已收到您的留言，会由我们团队的同事亲自阅读。",
  ],
} as const satisfies Record<string, readonly string[]>;

interface TextosDoAviso {
  aberturas: Record<MotivoComAbertura, readonly string[]>;
  fechos: { sem_equipe: readonly string[]; fora_de_expediente: readonly string[]; com_equipe: readonly string[] };
  fechoDoOptOut: string;
}

const TEXTOS = {
  pt: {
    aberturas: ABERTURAS,
    fechos: FECHOS,
    fechoDoOptOut: "Encaminhei seu pedido para uma pessoa da equipe confirmar.",
  },
  es: {
    aberturas: ABERTURAS_ES,
    fechos: FECHOS_ES,
    fechoDoOptOut: "Le pasé tu solicitud a una persona del equipo para que la confirme.",
  },
  tr: {
    aberturas: ABERTURAS_TR,
    fechos: FECHOS_TR,
    fechoDoOptOut: "Talebinizi onaylaması için ekibimizden birine ilettim.",
  },
  fr: {
    aberturas: ABERTURAS_FR,
    fechos: FECHOS_FR,
    fechoDoOptOut: "J'ai transmis votre demande à une personne de l'équipe pour qu'elle la confirme.",
  },
  nl: {
    aberturas: ABERTURAS_NL,
    fechos: FECHOS_NL,
    fechoDoOptOut: "Ik heb uw verzoek doorgestuurd naar een collega om het te bevestigen.",
  },
  "pt-pt": {
    aberturas: ABERTURAS_PT_PT,
    fechos: FECHOS_PT_PT,
    fechoDoOptOut: "Encaminhei o seu pedido para uma pessoa da equipa confirmar.",
  },
  en: {
    aberturas: ABERTURAS_EN,
    fechos: FECHOS_EN,
    fechoDoOptOut: "I've passed your request to someone on the team to confirm it.",
  },
  zh: {
    aberturas: ABERTURAS_ZH,
    fechos: FECHOS_ZH,
    fechoDoOptOut: "我已经把您的请求转给团队的同事确认。",
  },
} satisfies Record<string, TextosDoAviso>;

/**
 * `organizations.locale` → o conjunto de frases: a variante exata, depois a língua. O que não
 * tem frases próprias (ou não foi lido) segue no idioma padrão do produto, e não em português:
 * a empresa que o lê pode ser de qualquer país.
 */
function doIdioma<T>(textos: Record<string, T> & { en: T }, idioma: string | null | undefined): T {
  const porCodigo: Record<string, T | undefined> = textos;
  const procurar = (bruto: string) => {
    const codigo = bruto.trim().toLowerCase();
    return porCodigo[codigo] ?? porCodigo[codigo.split("-")[0]!];
  };
  return procurar(idioma ?? "") ?? procurar(IDIOMA_PADRAO) ?? textos.en;
}

/**
 * Variante DETERMINÍSTICA por lead: sha256(lead_id) → uint32 → módulo.
 *
 * É a MESMA regra de `pickReentryVariant` (`lib/agent-engine/agent/reentry-template.ts`),
 * reescrita aqui em vez de importada porque aquela vive no motor (`agent-engine`)
 * e este módulo é dos DOIS mundos — o do CRM não pode importar do motor sem
 * arrastar `pg` para dentro de uma rota Next.
 */
function variante<T>(leadId: string, opcoes: readonly T[]): T {
  const digest = createHash("sha256").update(leadId).digest();
  return opcoes[digest.readUInt32BE(0) % opcoes.length]!;
}

/**
 * O que o cliente lê. Uma frase, sem jargão, sem prometer o que não se cumpre.
 *
 * `quem` é `null` quando a leitura de disponibilidade falhou — e aí a frase é a
 * conservadora, pelo mesmo motivo de `expectativaDeAtendimento`: errar para o
 * lado de prometer menos é recuperável; prometer o que não se cumpre, não.
 *
 * `leadId` entra SÓ como semente do sorteio — nada dele aparece no texto. O nome
 * do contato também não: o aviso sai por um caminho determinístico, sem modelo, e
 * uma saudação montada em código ("Oi, {nome}!") em cima de uma conversa já em
 * andamento soa a robô — que é exatamente o que ele é, mas não precisa parecer
 * duas vezes.
 *
 * `fraseConfigurada` (#3725) — a frase que o TENANT escreveu para o agente
 * (`ai_agents.config.aviso_de_handoff`, ver `./frase-do-aviso-configurada`).
 * Quando ela existe e passa na validação, é ELA que o cliente lê: substitui o
 * aviso inteiro, fecho incluído — exceto em `pedido_de_saida`, que sai sempre com
 * a confirmação de saída, e em `suspeita_de_opt_out`, que não promete nada. O
 * padrão do produto é curto e humano justamente porque a frase fixa antiga ("Prefiro não arriscar aqui: passei seu
 * pedido para um atendente humano.") soava a robô no meio de uma conversa de
 * venda — quem quiser o próprio tom, escreve na configuração do agente.
 */
export function textoDoAviso(
  motivo: MotivoDoAviso,
  quem: QuemPodeAssumir | null,
  leadId: string,
  idioma: string | null = null,
  fraseConfigurada: string | null = null,
): string {
  const configurada = fraseConfigurada === null ? null : normalizarFraseDoAviso(fraseConfigurada);
  if (motivo === "suspeita_de_opt_out") return variante(leadId, doIdioma<readonly string[]>(READ_BY_A_PERSON, idioma));
  // A frase do tenant fala de passagem ("já chamei o time"); quem pediu para
  // PARAR precisa ler a confirmação de saída, então o opt-out nunca a usa.
  if (configurada !== null && motivo !== "pedido_de_saida") return configurada;
  const textos = doIdioma<TextosDoAviso>(TEXTOS, idioma);
  const abertura = variante(leadId, textos.aberturas[motivo]);

  if (motivo === "pedido_de_saida") {
    // Sem fecho de expediente: quem pediu para parar não está esperando
    // atendimento, então "aguarde um instante" seria a resposta errada à
    // pergunta que ele fez.
    return `${abertura} ${textos.fechoDoOptOut}`;
  }

  const fecho =
    quem === null || quem.total === 0
      ? variante(leadId, textos.fechos.sem_equipe)
      : quem.disponiveis === 0
        ? variante(leadId, textos.fechos.fora_de_expediente)
        : variante(leadId, textos.fechos.com_equipe);

  return `${abertura} ${fecho}`;
}
