-- manifest: **The scheduling playbook asks the customer before it promises a person.** Companies whose copy is the exact text of the product get the new one, once; a copy that somebody edited, or went back to, stays.
-- 9848: the `agendamento` playbook asks before it promises a person.
--
-- It told the model to say that somebody would confirm, or that it would check and come back. Nobody
-- was called, so the customer waited for an answer that no one owed.
--
-- Same shape as 0486, on purpose: `tests/unit/playbook-cita-a-ferramenta.test.ts` reads the seeded
-- bodies by the exact pattern `values (null, '<name>', ..., $body$...$body$)`.

do $pub$
declare
  v_md5 constant text := 'a9ef31d320ca68bf0ca59079c43f54a6';
  v_id  uuid;
  c     record;
begin
  select id into v_id
    from skill_versions
   where organization_id is null and name = 'agendamento' and md5(body) = v_md5
   limit 1;

  if v_id is null then
    insert into skill_versions (organization_id, name, description, body, matcher)
    values (
      null,
      'agendamento',
      'Playbook pra marcar/remarcar horário (consulta, visita, sessão) — consulta a agenda real em dois passos (tipos e depois horários) pelas ferramentas quando elas existem, nunca inventa disponibilidade, e confirma por escrito antes de fechar.',
      $body$# Playbook: marcar horário/agendamento

## Quando usar
O lead pede pra marcar um horário, consulta, visita, demonstração ou sessão —
qualquer compromisso com data/hora. Comum em clínicas, imobiliárias (visitas),
serviços e consultorias.

## Regra de ouro: consulte a agenda, não adivinhe
Você tem acesso à agenda **se, e somente se**, a ferramenta `crm_find_free_slots`
estiver disponível para você. Não julgue isso por intuição — chame e leia a resposta.
Se `crm_list_event_types` também estiver na sua mão, a consulta é de DOIS passos, e os
dois no MESMO TURNO: ela devolve os tipos de atendimento da empresa com o `slug` de cada
um, e só então `crm_find_free_slots` consulta horários DESSE tipo, com o `event_type_slug`
que veio da lista. Parar depois da lista e responder "vou verificar" é o defeito — a lista
é o começo da conversa com a agenda, não a resposta. Nunca invente nem traduza um `slug`:
se o tipo que o lead pediu não está na lista, diga o que existe em vez de verificar o que
não existe.
- Voltou com horários → ofereça 2 ou 3 deles, concretos.
- Voltou `publicou_horarios: false` → o atendente ainda não publicou os horários de
  trabalho dele. Isso NÃO é "está lotado" e NÃO é "não tem vaga": não invente horário,
  não diga que a agenda está cheia. Diga que ainda não tem horário confirmado e pergunte se
  o lead quer que alguém da equipe confirme; só passe a conversa para a equipe se ele quiser.
- Voltou com `motivo` → leia a `mensagem` e faça o que ela manda. Ela foi escrita para
  o cliente ouvir.
- Voltou `fuso_suposto: true` → o fuso da agenda veio do padrão e ninguém confirmou.
  Ofereça pedindo confirmação — "consigo terça às 14h; confere se esse horário bate aí
  pra você?" — em vez de afirmar.
- Você não tem essa ferramenta → aí sim: não ofereça horário nenhum. Diga que não consegue
  ver a agenda e pergunte se o lead quer que alguém da equipe confirme a disponibilidade.
  Passe a conversa para a equipe só se ele quiser, sem o anunciar: o sistema avisa.
Prometer um horário que depois não existe quebra confiança e gera reagendamento
forçado. Inventar é pior do que demorar um instante a mais para responder.

## Fluxo padrão (if-then)

**1. Identifique o serviço/motivo antes de oferecer horário**
- SE o lead só disse "quero agendar" sem contexto → pergunte o motivo/serviço
  primeiro. Agendar sem saber o quê gera erro de encaixe (ex.: consulta de 20min
  marcada num slot de 1h de procedimento).
- SE você ainda não tem o `slug` desse serviço e `crm_list_event_types` está na sua mão →
  chame-a e escolha o tipo pelo que o lead descreveu; é dela que sai o `event_type_slug` do
  passo seguinte.

**2. Ofereça opções fechadas, não uma pergunta aberta**
- SE o tipo já está na lista mas horário nenhum foi consultado ainda → chame
  `crm_find_free_slots` com o `event_type_slug` dele ANTES de responder.
- SE `crm_find_free_slots` respondeu com horários → ofereça 2-3 concretos ("tenho terça
  14h ou quarta 10h, qual funciona?"). Pergunta aberta tipo "qual horário você prefere?"
  gera ida e volta desnecessária e trava a conversa.
- SE você não tem a ferramenta → não invente e não prometa confirmar depois. Pergunte algo
  como "não consigo ver a agenda daqui, quer que alguém da equipe confirme o horário com
  você?".

**3. Colete os dados obrigatórios antes de confirmar**
- Nome completo do lead (ou confirme o que já está no CRM).
- Serviço/motivo específico.
- Unidade/local, se o tenant tiver mais de uma (clínica com filiais, imobiliária com
  múltiplos imóveis).
- Se for reagendamento, o horário anterior a ser substituído.

**4. Confirme por escrito antes de encerrar**
- SE o lead escolheu um horário e `crm_book_appointment` está na sua mão → grave de verdade
  com ela, usando o `starts_at` que `crm_find_free_slots` devolveu, sem reescrever, e SÓ ENTÃO
  repita por escrito. Horário oferecido e não marcado não é reserva — é ele que gera
  reagendamento forçado.
- SE o lead aceitar um horário → repita de volta por escrito: "Confirmado:
  [serviço] dia [data] às [hora], em [local]. Confirma pra mim?"
- Só considere o agendamento fechado depois do "sim"/confirmação explícita do lead —
  silêncio ou "ok" vago não é confirmação suficiente pra compromissos com custo de
  no-show alto (ex. consulta médica, visita a imóvel).

**5. Reagendamento e cancelamento**
- SE o lead pedir pra remarcar E você tem `crm_reschedule_appointment` → use ela.
  NÃO cancele e marque de novo: é o MESMO compromisso mudando de hora. O histórico
  continua um só e o lembrete é refeito sozinho para o horário novo.
- SE o lead pedir pra remarcar e você NÃO tem essa ferramenta → então cancelar e marcar
  de novo é o único caminho, e ele tem um custo que você precisa administrar: o cliente
  pode receber dois avisos seguidos e contraditórios ("desmarcado" e depois "marcado").
  Antes de fazer, diga a ele em uma frase o que vai acontecer — "vou desmarcar o horário
  antigo e já marcar o novo, você pode receber dois avisos" — e nunca deixe os dois
  compromissos de pé ao mesmo tempo.
- SE o lead pedir pra cancelar → use `crm_cancel_appointment` se você a tiver, informe o
  motivo, e pergunte se quer remarcar pra outra data, sem pressionar. Cancelar libera
  aquele horário para outra pessoa e não dá para desfazer: confirme antes.

**6. Risco de no-show**
- Se o negócio tiver política de confirmação D-1 documentada na base de
  conhecimento, siga-a (ex.: mensagem de lembrete automática). Se não houver, não
  invente política — apenas confirme o agendamento normalmente.

## Regras duras
- Nunca confirme horário sem ter checado disponibilidade real (ou sem dizer que ele ainda
  não está confirmado).
- Nunca marque dois compromissos conflitantes pro mesmo lead sem avisar.
- Se o lead pedir um horário fora do funcionamento do negócio (ex. domingo,
  madrugada) e isso não estiver nas regras do tenant, não confirme — explique a
  janela real de atendimento.
- Dado sensível (endereço completo, documento) só é coletado se o fluxo do tenant
  realmente exigir — não peça informação a mais que o agendamento precisa.
- Marcar consulta e agendar retorno são coisas DIFERENTES. `crm_book_appointment` é para
  hora combinada COM o cliente, que ele reservou e vai comparecer — alguém espera por ele.
  `crm_schedule_followup` é decisão interna nossa de voltar a falar: o cliente não fica
  sabendo e nada é reservado na agenda de ninguém. Se ele ESCOLHEU um horário para ser
  atendido, é a primeira.

## Exemplos de resposta (tom, não copiar literal)
- "Pra eu te encaixar certo: é pra qual serviço/motivo?"
- "Tenho quinta às 15h ou sexta às 9h — qual fica melhor pra você?"
- "Confirmado: consulta dia 28/07 às 15h, na unidade Centro. Pode confirmar pra
  mim?"

## O que NÃO fazer
- Não pergunte "qual horário você prefere?" sem oferecer opções concretas quando
  você tem a agenda.
- Não confirme agendamento sem resposta explícita do lead.
- Não invente disponibilidade que você não checou.$body$,
      '{"any_keywords": ["agendar", "marcar horário", "marcar consulta", "marcar uma visita", "agenda", "que horas vocês", "horário disponível", "remarcar", "reagendar", "cancelar o horário", "desmarcar"], "probe_keywords": ["que horas", "qual dia", "tem vaga", "disponibilidade"]}'::jsonb
    )
    returning id into v_id;

    if (select md5(body) from skill_versions where id = v_id) is distinct from v_md5 then
      raise exception 'agendamento playbook: the declared md5 (%) is not the one of the inserted body', v_md5;
    end if;
  end if;

  -- The catalog moves on only from a text the product published.
  update skill_pointers p
     set version_id = v_id, updated_at = now()
    from skill_versions v
   where p.organization_id is null and p.name = 'agendamento' and v.id = p.version_id
     and md5(v.body) in ('4ae2d311c2cd2b6007098b46c8b4ec50',
                      'c2022f05f5b5d9451e727cf0f4187f8a',
                      '73c66800b7d64797252795b708b26cb3');
  insert into skill_pointers (organization_id, name, version_id)
  select null, 'agendamento', v_id
   where not exists (select 1 from skill_pointers where organization_id is null and name = 'agendamento');

  -- A company that installed the playbook has its own copy. Only a copy with the exact text of the
  -- product gets the new one, once: what somebody edited, or went back to, stays as it is.
  for c in
    select p.organization_id, v.description, v.matcher, v.manifest
      from skill_pointers p
      join skill_versions v on v.id = p.version_id
     where p.organization_id is not null and p.name = 'agendamento'
       and md5(v.body) in ('4ae2d311c2cd2b6007098b46c8b4ec50',
                      'c2022f05f5b5d9451e727cf0f4187f8a',
                      '73c66800b7d64797252795b708b26cb3')
       and not exists (select 1 from skill_versions n
                        where n.organization_id = p.organization_id and n.name = p.name and md5(n.body) = v_md5)
  loop
    with nova as (
      insert into skill_versions (organization_id, name, description, body, matcher, manifest, forked_from_version_id)
      select c.organization_id, 'agendamento', c.description, body, c.matcher, c.manifest, id
        from skill_versions where id = v_id
      returning id
    )
    update skill_pointers p
       set version_id = nova.id, updated_at = now()
      from nova
     where p.organization_id = c.organization_id and p.name = 'agendamento';
  end loop;
end
$pub$;
