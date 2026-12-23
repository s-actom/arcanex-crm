import { sql } from "./gov-helpers";

/**
 * Seeds one person into EVERY table of the organisation that can point at them,
 * with a marker in every text/json column. Used only against the disposable
 * invariant database: checks and unique indexes are dropped there so that a
 * generic row can be written into any table.
 */
export const MARCA = "Zzmarca";
export const TELEFONE = "+351912999777";
export const EMAIL = "zzmarca@invariant.test";
/** An address of the documentation range, only ever written by this seed. */
export const IP = "198.51.100.77";

export const ORG = "e1000000-0000-4000-8000-000000000001";
export const CONTATO = "e1000000-0000-4000-8000-000000000002";
export const CONVERSA = "e1000000-0000-4000-8000-000000000003";
export const NEGOCIO = "e1000000-0000-4000-8000-000000000004";
export const CHAMADA = "e1000000-0000-4000-8000-000000000005";
export const CASO = "e1000000-0000-4000-8000-000000000006";
export const MENSAGEM = "e1000000-0000-4000-8000-000000000007";
export const TAREFA = "e1000000-0000-4000-8000-000000000008";
export const COMPROMISSO = "e1000000-0000-4000-8000-000000000009";
export const PESSOA = "e1000000-0000-4000-8000-00000000000a";

/** Tables that hold person data without a column or FK pointing at the person. */
export const SEM_LIGACAO_DECLARADA = [
  "agent_inbox_items",
  "api_audit_log",
  "event_log",
  "company_people",
  "idempotency_keys",
  "incidents",
  "merge_queue",
  "people",
  "webhook_events_log",
];

const TIPOS = "('text','character varying','jsonb','json','text[]','citext','character','bytea','jsonb[]','inet','cidr')";

/** Catalogue query: tables with organization_id linked to a person, directly or through another table. */
export const TABELAS_LIGADAS = `
  with recursive fk as (
    select conrelid c, confrelid p from pg_constraint where contype='f' and connamespace='public'::regnamespace
  ), alc(oid) as (
    select oid from pg_class where relnamespace='public'::regnamespace
       and relname in ('contacts','conversations','crm_leads','voice_calls','crm_tasks')
    union
    select fk.c from fk join alc on fk.p=alc.oid
     where fk.p not in (select oid from pg_class where relname in ('organizations','users'))
  ), porcol as (
    select a.attrelid oid from pg_attribute a join pg_class c on c.oid=a.attrelid
     where c.relnamespace='public'::regnamespace and c.relkind='r' and not a.attisdropped
       and a.attname ~ '(contact|conversation|lead|call|task|message|appointment|case|deal)_id$|^(phone|phone_number|email)$'
  ), t as (
    select oid from alc union select oid from porcol
    union select c.oid from pg_class c where c.relnamespace='public'::regnamespace
      and c.relname in (${SEM_LIGACAO_DECLARADA.map((t) => `'${t}'`).join(",")})
  )
  select c.oid, c.relname from t join pg_class c on c.oid=t.oid
   where c.relkind='r' and c.relnamespace='public'::regnamespace
     and exists(select 1 from pg_attribute o where o.attrelid=c.oid and o.attname='organization_id' and not o.attisdropped)`;

export function colunasLigadas(): string[] {
  return sql(`
    select t.relname||'.'||a.attname
      from (${TABELAS_LIGADAS}) t
      join pg_attribute a on a.attrelid=t.oid and a.attnum>0 and not a.attisdropped
     where format_type(a.atttypid,null) in ${TIPOS}
     order by 1;`)
    .split("\n")
    .filter(Boolean);
}

export function semear(): void {
  sql(`
insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}','org-inventario-lgpd','Org inventario','Org inventario') on conflict do nothing;
do $$ declare r record; begin
  -- generic rows point at parents that do not exist; FKs towards the person stay, so ON DELETE still runs
  for r in select conrelid::regclass t, conname from pg_constraint where connamespace='public'::regnamespace and conrelid<>0
    and (contype='c' or (contype='f' and confrelid not in ('public.contacts'::regclass,'public.conversations'::regclass,
      'public.crm_leads'::regclass,'public.voice_calls'::regclass,'public.messages'::regclass,'public.agent_cases'::regclass,
      'public.organizations'::regclass))) loop
    execute format('alter table %s drop constraint if exists %I', r.t, r.conname); end loop;
end $$;
-- the seeded rows point at parents that do not exist; this guard would reject their redaction
alter table public.import_rows disable trigger trg_import_rows_same_org;
alter table public.company_people disable trigger user;
do $$
declare tb record; col record; lig record; cols text; vals text; v text; n int := 0; fixo uuid; usado boolean;
begin
  set local session_replication_role = replica;
  insert into public.contacts (id, organization_id, name, display_name, phone_number, email)
    values ('${CONTATO}','${ORG}','${MARCA} Pessoa','${MARCA} Pessoa','${TELEFONE}','${EMAIL}');
  -- and every other free column of the record itself
  for col in select a.attname, format_type(a.atttypid,null) ty from pg_attribute a
     where a.attrelid='public.contacts'::regclass and a.attnum>0 and not a.attisdropped and a.attgenerated=''
       and a.attname not in ('name','display_name','phone_number','email','is_anonymized') loop
    begin
      execute format('update public.contacts set %I = %s where id=%L and %I is null', col.attname,
        case when col.ty in ('text','citext','character varying') then quote_literal('${MARCA} contacto')
             when col.ty='jsonb' then quote_literal('{"a":"${MARCA}"}') when col.ty='text[]' then quote_literal('{${MARCA}}')
             when col.ty='bytea' then quote_literal('${MARCA}') when col.ty='inet' then quote_literal('${IP}') else 'null' end, '${CONTATO}', col.attname);
    exception when others then raise warning 'SEMEAR contacts.%: %', col.attname, sqlerrm; end;
  end loop;
  -- the worker's own queue is written by the product, never seeded
  for tb in select * from (${TABELAS_LIGADAS}) x where x.relname not in ('contacts','lgpd_apagamentos_pendentes') loop
    -- one row per way the table can point at the person, each row with that link only
    for lig in
      select a.attname::text as col from pg_attribute a
       where a.attrelid=tb.oid and a.attnum>0 and not a.attisdropped
         and a.attname in ('contact_id','conversation_id','lead_id','crm_lead_id','case_id','message_id','appointment_id')
      union all
      select 'nenhuma' where not exists (select 1 from pg_attribute a where a.attrelid=tb.oid and not a.attisdropped
         and a.attname in ('contact_id','conversation_id','lead_id','crm_lead_id','case_id','message_id','appointment_id'))
    loop
      -- an appointment always carries its contact (fn_appointment_stamp refuses the rest)
      continue when tb.relname='calendar_appointments' and lig.col <> 'contact_id';
      cols:=''; vals:=''; n:=n+1;
      for col in select a.attname, format_type(a.atttypid,a.atttypmod) ty, a.attnotnull nn, a.atthasdef hd, a.attgenerated g, a.attidentity i, ty.typtype tt, a.atttypid tid
                 from pg_attribute a join pg_type ty on ty.oid=a.atttypid where a.attrelid=tb.oid and a.attnum>0 and not a.attisdropped loop
        v:=null;
        if col.g<>'' or col.i<>'' then continue; end if;
        if col.attname='organization_id' then v:=quote_literal('${ORG}');
        elsif col.attname='id' and col.ty='uuid' then
          fixo:=case tb.relname when 'conversations' then '${CONVERSA}' when 'crm_leads' then '${NEGOCIO}'
             when 'voice_calls' then '${CHAMADA}' when 'agent_cases' then '${CASO}'
             when 'messages' then '${MENSAGEM}' when 'crm_tasks' then '${TAREFA}'
             when 'calendar_appointments' then '${COMPROMISSO}' when 'people' then '${PESSOA}' end::uuid;
          usado:=false;
          if fixo is not null then execute format('select exists(select 1 from public.%I where id=$1)', tb.relname) into usado using fixo; end if;
          v:=case when fixo is null or usado then 'gen_random_uuid()' else quote_literal(fixo) end;
        elsif col.attname in ('contact_id','conversation_id','lead_id','crm_lead_id','case_id','message_id','appointment_id') then
          if col.attname <> lig.col and not col.nn then continue; end if;
          v:=quote_literal(case col.attname when 'contact_id' then '${CONTATO}' when 'conversation_id' then '${CONVERSA}'
             when 'case_id' then '${CASO}' when 'message_id' then '${MENSAGEM}' when 'appointment_id' then '${COMPROMISSO}' else '${NEGOCIO}' end);
        elsif col.attname in ('entity_id','ref_id','resource_id','target_id') and col.ty='uuid' then v:=quote_literal('${CONTATO}');
        elsif col.attname in ('entity_kind','ref_kind','resource_type','target_kind') then v:=quote_literal('contact');
        elsif col.attname='status' and tb.relname='crm_leads' then v:=quote_literal('won');
        elsif col.attname='status' and tb.relname='calendar_appointments' then v:=quote_literal('cancelled');
        elsif col.attname in ('service_occurrence_id','is_merged_into','is_anonymized','deleted_at') or col.attname like '%redacted_at' or col.attname like 'anonymized%' then continue;
        elsif col.tt='e' then select quote_literal(enumlabel)||'::'||col.ty into v from pg_enum where enumtypid=col.tid order by enumsortorder limit 1;
        elsif col.ty in ('text','citext') or col.ty like 'character varying%' then
          v:=quote_literal(case when col.attname ~ 'storage_path|pdf_path' then '${ORG}/${MARCA}-ficheiro' when col.attname ~ 'phone|address' then '${TELEFONE} ${MARCA}' else '${MARCA} texto ' || n end);
        elsif col.ty='jsonb' or col.ty='json' then
          v:=case when col.attname='tool_calls' then quote_literal('[{"step":1,"text":"${MARCA}","tool_calls":[{"tool_name":"x","args":{"a":"${MARCA}"}}]}]')
                  when col.attname in ('ferramentas','kb_sources','skills','tentativas','objections','commitments','citations','actions_result','secondary_cnaes','proposals') then quote_literal('["${MARCA}"]')
                  else quote_literal('{"body":"${MARCA}","phone_number":"${TELEFONE}","contact_id":"${CONTATO}"}') end;
        elsif col.ty='text[]' then v:=quote_literal('{${MARCA}}');
        elsif col.ty='bytea' then v:=quote_literal('${MARCA}');
        elsif col.ty in ('inet','cidr') then v:=quote_literal('${IP}');
        elsif col.nn and not col.hd then
          if col.ty='uuid' then v:='gen_random_uuid()'; elsif col.ty like 'timestamp%' or col.ty='date' then v:='now()';
          elsif col.ty='boolean' then v:='false'; elsif col.ty like '%[]' then v:=quote_literal('{}');
          elsif col.ty like 'time%' then v:=quote_literal('10:00'); elsif col.ty like 'character%' then v:=quote_literal('x'); else v:='1'; end if;
        end if;
        if v is not null then cols:=cols||','||quote_ident(col.attname); vals:=vals||','||v; end if;
      end loop;
      begin execute format('insert into public.%I (%s) values (%s)', tb.relname, substr(cols,2), substr(vals,2));
      exception when others then raise warning 'SEMEAR % (%): %', tb.relname, lig.col, sqlerrm; end;
    end loop;
  end loop;
  update public.contacts set person_id='${PESSOA}' where id='${CONTATO}';
  update public.company_people set person_id='${PESSOA}', job_title='${MARCA} cargo', department='${MARCA} area', notes='${MARCA} nota' where organization_id='${ORG}';
end $$;`);
}

/** Every `table.column` of the organisation that still holds the marker or the phone. */
export function residuo(): string[] {
  return sql(`
    create temp table zz_res(x text);
    do $$ declare t record; n int; begin
      for t in select k.relname, a.attname, format_type(a.atttypid,null) ty from pg_class k
        join pg_attribute a on a.attrelid=k.oid and a.attnum>0 and not a.attisdropped
       where k.relnamespace='public'::regnamespace and k.relkind='r' and format_type(a.atttypid,null) in ${TIPOS}
         and exists(select 1 from pg_attribute o where o.attrelid=k.oid and o.attname='organization_id' and not o.attisdropped) loop
        execute format('select count(*) from public.%I where organization_id = %L and %s ~* %L', t.relname, '${ORG}',
          case when t.ty='bytea' then format('encode(%I,''escape'')', t.attname) else format('%I::text', t.attname) end,
          '${MARCA}|912999777|198\\.51\\.100\\.77') into n;
        if n>0 then insert into zz_res values (t.relname||'.'||t.attname); end if;
      end loop; end $$;
    select x from zz_res order by 1;`)
    .split("\n")
    .filter((l) => l.includes("."));
}

/** The batched half of an erasure: every event processed, then the worker's batch. */
export function tratarFila(): string {
  sql(`update public.event_log set status='done' where organization_id='${ORG}' ;
       update public.lgpd_apagamentos_pendentes set next_attempt_at = now() where organization_id='${ORG}';`);
  const r = sql("select public.fn_lgpd_tratar_apagamentos(100)::text;");
  return r;
}
