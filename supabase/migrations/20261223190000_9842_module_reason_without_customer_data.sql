-- manifest: **The reason a module was suspended never carries what a customer wrote.** The reason is the text of a database error, shown on the modules screen and by the update; an error about a refused value quotes that value. It is now cut before the value and starts with the error code. A disk failure of the database server (58030) also stops the update instead of suspending the module.
-- 9842 - the reason of a suspended module, without customer data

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
      -- Falta de memória ou de disco (classe 53, e 58030) também é do servidor, e não do módulo.
      when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then
        raise;
      when others then
        update public.modulos_instalados
          set estado = 'suspenso', motivo_suspensao = sqlstate || ': ' || case when sqlstate like '22%'
                -- class 22 quotes the value it refused, which a customer may have written
                then regexp_replace(sqlerrm, '["''`«»„“”‘’‚‹›「『].*$', '...') else sqlerrm end
          where modulo = r.modulo;
    end;
  end loop;
  perform pg_notify('pgrst', 'reload schema');
end $$;
