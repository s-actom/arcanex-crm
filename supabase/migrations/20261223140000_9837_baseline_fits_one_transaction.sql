-- manifest: **The baseline fits one transaction, with every optional module installed.** `fn_aplicar_travas_de_suporte` dropped and created again three policies per table on every call, and the file calls it 14 times plus once per module: each dropped policy holds a lock entry until commit, and with seven modules the lock table ran out (`out of shared memory`). It now touches only the policies that differ. Running out of memory or disk no longer marks a module as suspended, and a suspended module no longer undoes the whole update when the kit applies the file in one transaction.
-- 9837 - baseline fits one transaction

create or replace function public.fn_aplicar_travas_de_suporte()
returns void
language plpgsql
set search_path = public
as $f$
declare r record; p record; v_check text;
begin
 for r in select c.oid,c.relname,case when c.relname='organizations' then 'id' else 'organization_id' end as col,
  has_table_privilege('authenticated',c.oid,'insert') or has_table_privilege('authenticated',c.oid,'update') or has_table_privilege('authenticated',c.oid,'delete') as gravavel
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind='r' and c.relrowsecurity
 and (exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='organization_id' and not a.attisdropped) or c.relname='organizations')
 loop
 v_check:=format('public.fn_support_write_allowed(%I)',r.col);
 for p in select x.nome,x.cmd,x.cmd_sql,x.usa_using,x.usa_check,k.oid as existente,
   not k.polpermissive and k.polcmd=x.cmd and k.polroles=array['authenticated'::regrole::oid]
    and pg_get_expr(k.polqual,k.polrelid) is not distinct from case when x.usa_using then substr(v_check,8) end
    and pg_get_expr(k.polwithcheck,k.polrelid) is not distinct from case when x.usa_check then substr(v_check,8) end as igual
  from (values ('support_write_insert','a'::"char",'insert',false,true),('support_write_update','w','update',true,true),('support_write_delete','d','delete',true,false)) x(nome,cmd,cmd_sql,usa_using,usa_check)
  left join pg_policy k on k.polrelid=r.oid and k.polname=x.nome
 loop
  -- Tabela server-only mantém ZERO policies, contrato mais restritivo. A trava que já está
  -- certa fica: recriá-la prende uma entrada da tabela de trancas até ao fim da transação.
  if p.existente is not null and (not r.gravavel or not p.igual) then
   execute format('drop policy %I on public.%I',p.nome,r.relname);
  end if;
  if r.gravavel and p.igual is not true then
   execute format('create policy %I on public.%I as restrictive for %s to authenticated',p.nome,r.relname,p.cmd_sql)
    ||case when p.usa_using then ' using ('||v_check||')' else '' end
    ||case when p.usa_check then ' with check ('||v_check||')' else '' end;
  end if;
 end loop;
 end loop;
end $f$;

revoke execute on function public.fn_aplicar_travas_de_suporte() from public, anon, authenticated, service_role;

create or replace function public.fn_reaplicar_modulos_instalados()
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  r record;
begin
  for r in select modulo from public.modulos_instalados order by modulo loop
    begin
      if to_regprocedure(format('public.fn_%s_provisionar()', r.modulo)) is null then
        raise exception 'a provisionadora de % não existe nesta versão', r.modulo;
      end if;
      execute format('select public.%I()', 'fn_' || r.modulo || '_provisionar');
      update public.modulos_instalados
        set estado = 'ativo', motivo_suspensao = null, reaplicado_em = now()
        where modulo = r.modulo;
    exception
      -- Disputa de trava com o app no ar NÃO é defeito do módulo: relançar desfaz esta
      -- passada inteira (nenhum módulo é marcado), e o texto do Postgres — "deadlock
      -- detected", "could not obtain lock" — é o que o kit reconhece como disputa e o faz
      -- aplicar de novo. Suspender aqui tiraria do ar um módulo que só precisava esperar.
      -- Falta de memória ou de disco (classe 53) também é do servidor, e não do módulo.
      when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources then
        raise;
      when others then
        update public.modulos_instalados
          set estado = 'suspenso', motivo_suspensao = sqlerrm
          where modulo = r.modulo;
    end;
  end loop;
  perform pg_notify('pgrst', 'reload schema');
end $$;

create or replace function public.fn_conferir_modulos_instalados()
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  v_suspensos text;
begin
  select string_agg(modulo, ', ' order by modulo) into v_suspensos
    from public.modulos_instalados where estado = 'suspenso';
  -- A mensagem NÃO repete o erro original, e isso é o ponto: se a provisionadora falhou com
  -- "already exists" e o texto viesse junto, a linha casaria com a lista de erros benignos do
  -- kit e seria ENGOLIDA — exatamente o silêncio que esta função existe para impedir. O motivo
  -- fica em modulos_instalados.motivo_suspensao; o aviso só nomeia o módulo.
  -- O kit aplica o arquivo numa só transação: um ERROR aqui desfazia a marca e a atualização
  -- inteira por causa de um módulo opcional. Ele avisa que é ele e lê o motivo antes do commit.
  if v_suspensos is not null and current_setting('arcanex.transacao_unica', true) = 'on' then
    raise warning 'modulo suspenso na atualizacao: %', v_suspensos;
  elsif v_suspensos is not null then
    raise exception 'modulo suspenso na atualizacao: % — o motivo esta em modulos_instalados.motivo_suspensao', v_suspensos;
  end if;
end $$;

revoke execute on function public.fn_reaplicar_modulos_instalados() from public, anon, authenticated, service_role;
revoke execute on function public.fn_conferir_modulos_instalados() from public, anon, authenticated, service_role;
