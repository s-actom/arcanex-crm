/**
 * O TEXTO QUE O MOTOR GRAVA — e que a tela mostra como veio.
 *
 * A linha do turno na timeline (`crm_lead_activities.reason`), o aviso do
 * espelho de etapa na Central, o resumo da passagem para uma pessoa e a razão
 * da nota do negócio são DADO: nascem no servidor e nunca passam por `t()` na
 * renderização. Por isso cada um é traduzido no instante em que é gravado, no
 * idioma da organização — e `pt-BR` devolve a chave, byte a byte o de antes.
 *
 * O conteúdo escrito pela IA (o compromisso, a próxima ação) NÃO é traduzido:
 * entra no `{texto}` depois da tradução, por função.
 */
export const TEXTOS_DO_MOTOR_GRAVADO = {
  // lib/leads/checkpoint-diff.ts — a linha "Resposta da IA" na timeline.
  "Nova objeção: {texto}": { es: "Nueva objeción: {texto}" },
  "{n} novas objeções: {texto}": { es: "{n} nuevas objeciones: {texto}" },
  "Novo compromisso: {texto}": { es: "Nuevo compromiso: {texto}" },
  "{n} novos compromissos: {texto}": { es: "{n} nuevos compromisos: {texto}" },
  "Próxima ação: {texto}": { es: "Próxima acción: {texto}" },

  // lib/agent-engine/edge/crm/move-lead-stage.ts — o aviso do espelho de etapa.
  "A IA não conseguiu responder a um cliente — assuma a conversa": { es: "La IA no pudo responder a un cliente — tome la conversación" },
  "A resposta da equipe a um caso não chegou ao cliente — responda pela conversa": { es: "La respuesta del equipo a un caso no llegó al cliente — responda desde la conversación" },
  "A equipe respondeu a um caso, mas a IA falhou em todas as tentativas de levar a resposta ao cliente. Abra a conversa e responda diretamente.": { es: "El equipo respondió un caso, pero la IA falló en todos los intentos de llevar la respuesta al cliente. Abra la conversación y responda directamente." },
  "A IA falhou em {n} conversas — estão na fila à espera de uma pessoa": { es: "La IA falló en {n} conversaciones — están en la cola esperando a una persona" },
  "Causa": { es: "Causa" },
  "O canal recusou o envio": { es: "El canal rechazó el envío" },
  "A IA terminou sem enviar resposta": { es: "La IA terminó sin enviar respuesta" },
  "O atendimento automático falhou": { es: "La atención automática falló" },
  "A conversa passou do limite de respostas automáticas": { es: "La conversación superó el límite de respuestas automáticas" },
  "Retorno automático desligado; estava marcado para {quando}.": { es: "Seguimiento automático desactivado; estaba programado para {quando}." },
  "A resposta da IA ficou retida até a conversa passar para uma pessoa. O cliente já a recebeu.": { es: "La respuesta de la IA quedó retenida hasta que la conversación pasó a una persona. El cliente ya la recibió." },
  "A voz usa o modelo {modelo}, que o fornecedor desliga em {data}": { es: "La voz usa el modelo {modelo}, que el proveedor desactiva el {data}" },
  "A partir dessa data as chamadas passam a usar {substituto}. Confirme o modelo em IA, Agentes, aba Voz, e faça uma chamada de teste.": { es: "A partir de esa fecha las llamadas usarán {substituto}. Revise el modelo en IA, Agentes, pestaña Voz, y haga una llamada de prueba." },
  "Desculpe, não foi possível continuar esta ligação. A nossa equipe já foi avisada. Até logo.": { es: "Disculpe, no fue posible continuar esta llamada. Nuestro equipo ya fue avisado. Hasta luego." },
  "Não tem vaga nesse horário, mas não consegui confirmar o resto da agenda.": { es: "No hay disponibilidad en ese horario, pero no pude confirmar el resto de la agenda." },
  "A IA não conseguiu continuar uma ligação — ligue de volta ao cliente": { es: "La IA no pudo continuar una llamada — devuelva la llamada al cliente" },
  "A ligação terminou antes do fim do atendimento.": { es: "La llamada terminó antes de completar la atención." },
  "O fornecedor de voz recusou a configuração: confirme o modelo em IA, Agentes, aba Voz": { es: "El proveedor de voz rechazó la configuración: revise el modelo en IA, Agentes, pestaña Voz" },
  "O fornecedor de voz não confirmou a configuração a tempo": { es: "El proveedor de voz no confirmó la configuración a tiempo" },
  "O serviço de voz não mostra as instruções que usa, e a ligação não pode seguir sem essa prova. Se confia nesse serviço, falta ligar VOICE_REALTIME_HIDES_INSTRUCTIONS=true na instalação": { es: "El servicio de voz no muestra las instrucciones que usa, y la llamada no puede seguir sin esa prueba. Si confía en ese servicio, falta activar VOICE_REALTIME_HIDES_INSTRUCTIONS=true en la instalación" },
  "A conexão com o fornecedor de voz falhou": { es: "Falló la conexión con el proveedor de voz" },
  "O agente de voz não tem instruções: escreva-as em IA, Agentes": { es: "El agente de voz no tiene instrucciones: escríbalas en IA, Agentes" },
  "Abra a Caixa de entrada para ver quem está à espera. Quando a falha estiver resolvida, selecione essas conversas e devolva-as à IA em lote.": { es: "Abra la bandeja de entrada para ver quién está esperando. Cuando se resuelva la falla, seleccione esas conversaciones y devuélvalas a la IA en lote." },
  "A IA tentou responder, as regras de segurança barraram a mensagem, e a resposta da correção automática também foi barrada. Se a frase barrada for uma condição comercial (preço, oferta, garantia, prazo), registre-a no catálogo ou num material ligado ao agente: a memória da empresa sozinha não autoriza a IA a afirmá-la. As regras ficam em IA, Agentes.": { es: "La IA intentó responder, las reglas de seguridad bloquearon el mensaje y la respuesta de la corrección automática también fue bloqueada. Si la frase bloqueada es una condición comercial (precio, oferta, garantía, plazo), regístrela en el catálogo o en un material vinculado al agente: la memoria de la empresa por sí sola no autoriza a la IA a afirmarla. Las reglas están en IA, Agentes." },
  "O assistente quis registrar um negócio já ganho — confirme": { es: "El asistente quiso registrar un negocio ya ganado — confírmelo" },
  "O assistente quis registrar um negócio já perdido — confirme": { es: "El asistente quiso registrar un negocio ya perdido — confírmelo" },
  "O assistente tentou criar um negócio direto em {etapa}, que no seu funil encerra o negócio. Só uma pessoa fecha um negócio, então nada foi criado. Abra o cliente: se o desfecho se confirmou, crie o negócio e encerre; se não, não há nada a fazer.": { es: "El asistente intentó crear un negocio directamente en {etapa}, que en su embudo cierra el negocio. Solo una persona cierra un negocio, así que no se creó nada. Abra el cliente: si el resultado se confirmó, cree el negocio y ciérrelo; si no, no hay nada que hacer." },
  "Um fluxo de acompanhamento, num caminho escolhido pela classificação da IA, ia levar este negócio para {etapa}, que encerra o negócio. Só uma pessoa decide isso: o card foi para a última etapa aberta. Abra o card e encerre se o desfecho se confirmou.": { es: "Un flujo de seguimiento, en un camino elegido por la clasificación de la IA, iba a llevar este negocio a {etapa}, que cierra el negocio. Solo una persona lo decide: la tarjeta fue a la última etapa abierta. Abra la tarjeta y ciérrela si el resultado se confirmó." },
  "O assistente acha que um negócio foi ganho — confirme": { es: "El asistente cree que se ganó un negocio: confírmelo" },
  "O assistente concluiu que este negócio deveria ir para {etapa}, que no seu funil é uma etapa de ganho. Só uma pessoa fecha um negócio. Ninguém mexeu no card: ele continua onde estava. Se a venda se confirmou, abra o card no funil e marque como ganho; se não, não há nada a fazer.": { es: "El asistente concluyó que este negocio debería ir a {etapa}, que en su embudo es una etapa de ganancia. Solo una persona cierra un negocio. Nadie tocó la tarjeta: sigue donde estaba. Si la venta se confirmó, abra la tarjeta en el embudo y márquela como ganada; si no, no hay nada que hacer." },
  "O assistente acha que um negócio se perdeu — confirme": { es: "El asistente cree que se perdió un negocio: confírmelo" },
  "O assistente concluiu que este negócio deveria ir para {etapa}, que no seu funil é uma etapa de perda. Só uma pessoa fecha um negócio. Ninguém mexeu no card: ele continua onde estava. Se o negócio se perdeu mesmo, abra o card no funil, marque como perdido e informe o motivo; se não, não há nada a fazer.": { es: "El asistente concluyó que este negocio debería ir a {etapa}, que en su embudo es una etapa de pérdida. Solo una persona cierra un negocio. Nadie tocó la tarjeta: sigue donde estaba. Si el negocio realmente se perdió, abra la tarjeta en el embudo, márquela como perdida e indique el motivo; si no, no hay nada que hacer." },
  "a etapa de destino do funil": { es: "la etapa de destino del embudo" },
  "nenhum funil liberado para este assistente": { es: "ningún embudo habilitado para este asistente" },
  "o negócio está num funil que este assistente não cuida": {
    es: "el negocio está en un embudo del que este asistente no se encarga",
  },
  "este assistente não cuida do funil onde o negócio está": {
    es: "este asistente no se encarga del embudo donde está el negocio",
  },
  "O assistente quis organizar um negócio de um funil que não é dele": {
    es: "El asistente quiso organizar un negocio de un embudo que no es suyo",
  },
  "O assistente concluiu que este negócio deveria ir para {etapa}, mas ele não cuida do funil onde o negócio está ({detalhe}). Ninguém mexeu no card. Se ele deveria cuidar desse funil, marque isso na configuração do assistente; se não, não há nada a fazer.":
    {
      es: "El asistente concluyó que este negocio debería ir a {etapa}, pero no se encarga del embudo donde está el negocio ({detalhe}). Nadie movió la tarjeta. Si debería encargarse de ese embudo, márcalo en la configuración del asistente; si no, no hay nada que hacer.",
    },
  "O assistente quis marcar um negócio como perdido — e isso exige um motivo": {
    es: "El asistente quiso marcar un negocio como perdido, y eso exige un motivo",
  },
  'O assistente concluiu que este negócio deveria ir para {etapa}, que no seu funil é uma etapa de perda. Perder um negócio exige um motivo, e o motivo é a razão que quem está no negócio reconhece — o assistente não inventa uma. Ninguém mexeu no card: ele continua onde estava. Se o negócio realmente se perdeu, abra o card no funil, use "Marcar como perdido" e informe o motivo; se não, não há nada a fazer.':
    {
      es: 'El asistente concluyó que este negocio debería ir a {etapa}, que en tu embudo es una etapa de pérdida. Perder un negocio exige un motivo, y el motivo es la razón que reconoce quien lleva el negocio: el asistente no se la inventa. Nadie movió la tarjeta: sigue donde estaba. Si el negocio realmente se perdió, abre la tarjeta en el embudo, usa "Marcar como perdido" e indica el motivo; si no, no hay nada que hacer.',
    },
  "O assistente quis mover um negócio — o funil exige campos antes": {
    es: "El asistente quiso mover un negocio, pero el embudo exige campos antes",
  },
  "O assistente concluiu que este negócio deveria ir para {etapa}, mas o seu funil exige o preenchimento de alguns campos antes de entrar nela. {detalhe} Ninguém mexeu no card: ele continua onde estava. Abra o negócio, preencha o que falta no dossiê e mova o card normalmente.":
    {
      es: "El asistente concluyó que este negocio debería ir a {etapa}, pero tu embudo exige rellenar algunos campos antes de entrar en ella. {detalhe} Nadie movió la tarjeta: sigue donde estaba. Abre el negocio, rellena lo que falta en el expediente y mueve la tarjeta normalmente.",
    },
  "Espelho de stage no CRM falhou — funil possivelmente inconsistente": {
    es: "Falló el reflejo de etapa en el CRM: el embudo puede estar inconsistente",
  },
  'lead_state avançou para "{etapaDeDestino}" no harness, mas crm_move_lead_stage falhou ({motivo}: {detalhe}). Reconcilie o stage no CRM manualmente.':
    {
      es: 'lead_state avanzó a "{etapaDeDestino}" en el harness, pero crm_move_lead_stage falló ({motivo}: {detalhe}). Concilia la etapa en el CRM manualmente.',
    },

  // lib/agent-engine/agent/declaracao.ts + lib/escalacao/briefing-da-passagem.ts — o resumo da passagem.
  "O que a pessoa quer: {texto}": { es: "Lo que la persona quiere: {texto}" },
  "Prometido a ela: {texto}": { es: "Lo que se le prometió: {texto}" },
  "{o_que} (até {prazo})": { es: "{o_que} (hasta {prazo})" },
  "Dados coletados automaticamente (confira antes de usar):": {
    es: "Datos recogidos automáticamente (compruébalos antes de usarlos):",
  },
  "Compromissos: {texto}": { es: "Compromisos: {texto}" },
  "Objeções: {texto}": { es: "Objeciones: {texto}" },
  "Dados coletados: {texto}": { es: "Datos recogidos: {texto}" },
  "Por que a IA passou: {texto}": { es: "Por qué la IA pasó la conversación: {texto}" },
  'NÃO ENVIADO ao cliente. A IA escreveu: "{texto}"': { es: 'NO ENVIADO al cliente. La IA escribió: "{texto}"' },
  "uma trava de segurança a barrou": { es: "lo bloqueó un control de seguridad" },
  "a IA escreveu outra depois dela": { es: "la IA escribió otra después" },
  "o aviso da passagem já tinha saído antes": { es: "el aviso del traspaso ya se había enviado" },
  "passava do tamanho que o canal aceita": { es: "superaba el tamaño que acepta el canal" },
  "foi escrita antes de a IA consultar mais dados": { es: "se escribió antes de que la IA consultara más datos" },
  'Quem passou escreveu: "{texto}"': { es: 'Quien la pasó escribió: "{texto}"' },
  "O que o cliente quer (segundo a IA — confira): {texto}": {
    es: "Lo que el cliente quiere (según la IA, compruébalo): {texto}",
  },
  "O que a IA já tentou:": { es: "Lo que la IA ya intentó:" },
  "Últimas mensagens do cliente (palavras dele): {texto}": {
    es: "Últimos mensajes del cliente (sus palabras): {texto}",
  },
  "Contexto acumulado (segundo a IA — confira):": { es: "Contexto acumulado (según la IA, compruébalo):" },
  "Caso: {texto}": { es: "Caso: {texto}" },
  "Bloqueio: {texto}": { es: "Bloqueo: {texto}" },
  'A pessoa que escalou escreveu: "{texto}"': { es: 'La persona que escaló escribió: "{texto}"' },
  "Valores e negociação: fora do escopo da IA.": { es: "Precios y negociación: fuera del alcance de la IA." },
  "Resposta comercial barrada; valores e negociação são exclusivos da equipe.": {
    es: "Respuesta comercial bloqueada; los precios y la negociación son exclusivos del equipo.",
  },

  // lib/leads/score-formula.ts — a razão da nota do negócio.
  "compromisso do cliente": { es: "compromiso del cliente" },
  "compromissos do cliente": { es: "compromisos del cliente" },
  "objeção em aberto": { es: "objeción abierta" },
  "objeções em aberto": { es: "objeciones abiertas" },
  "item de qualificação": { es: "dato de calificación" },
  "itens de qualificação": { es: "datos de calificación" },
  "outro fator": { es: "otro factor" },
  "outros fatores": { es: "otros factores" },
  "conversa em dia": { es: "conversación al día" },
  "resposta da IA a caminho": { es: "respuesta de la IA en camino" },
  "sem resposta além do esperado": { es: "sin respuesta más de lo esperado" },
  "sem resposta há muito tempo": { es: "sin respuesta desde hace mucho" },
  "limitado a {n}": { es: "limitado a {n}" },
  "sem parcelas relevantes além da base": { es: "sin factores relevantes además de la base" },

  // lib/wacalls/events-bridge.ts — a atividade da ligação na linha do tempo.
  "Chamada de voz atendida": { es: "Llamada de voz atendida" },
  "Chamada de voz perdida — {motivo}": { es: "Llamada de voz perdida — {motivo}" },
  "Chamada de voz sem resposta — {motivo}": { es: "Llamada de voz sin respuesta — {motivo}" },
  "O cliente mandou um áudio. A IA parou sem responder.": { es: "El cliente envió un audio. La IA se detuvo sin responder." },
} as const;
