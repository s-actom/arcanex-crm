-- manifest: **One attempt counter for sign-in, and strangers still cannot keep the owner out.** The sign-in service now counts wrong passwords and second factor codes in one place (9791), which replaces the earlier second factor brake (9846). While an account is held by wrong passwords, a sign-in from a network it already used gets through. Idempotent, mirrored in the baseline appendix.
-- 9854 - one attempt counter, and the known network gets in
alter table public.auth_tentativas add column if not exists passe_ate timestamptz;

create or replace function public.fn_limite_de_tentativas_do_auth(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mfa boolean := event ? 'factor_id';
  v_hoje date := (now() at time zone 'utc')::date;
  v_linha public.auth_tentativas;
  v_falhas integer;
begin
  -- O upsert trava a linha da conta: tentativas simultâneas entram em fila e
  -- cada uma lê o que a anterior gravou.
  insert into public.auth_tentativas as t (user_id, tipo, dia)
  values ((event->>'user_id')::uuid, case when v_mfa then 'mfa' else 'senha' end, v_hoje)
  on conflict (user_id, tipo) do update
    set falhas = case when t.dia >= excluded.dia then t.falhas else 0 end,
        dia = greatest(t.dia, excluded.dia)
  returning * into v_linha;

  -- 9854: the owner, let in from a network the account already used, is not held by the wrong
  -- passwords of strangers. Wrong ones still count.
  if v_linha.bloqueado_ate > now() and (v_mfa or v_linha.passe_ate is null or v_linha.passe_ate <= now()) then
    if v_mfa then
      -- `error`, e não `decision: reject`: a recusa por decisão encerra todas as
      -- sessões da pessoa, em todos os aparelhos.
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 429, 'message', 'Muitas tentativas. Aguarde e tente de novo.'));
    end if;
    -- A mesma resposta de senha errada: o bloqueio não diz se a conta existe.
    return jsonb_build_object('decision', 'reject', 'message', 'Invalid login credentials');
  end if;

  if not coalesce((event->>'valid')::boolean, false) then
    v_falhas := v_linha.falhas + 1;
    update public.auth_tentativas
       set falhas = v_falhas,
           bloqueado_ate = case
             when v_mfa and v_falhas >= 15 then (v_linha.dia + 1)::timestamp at time zone 'utc'
             when v_mfa and v_falhas % 3 = 0 then now() + interval '1 minute'
             when not v_mfa and v_falhas >= 10 then now() + interval '30 minutes'
             when not v_mfa and v_falhas >= 5 then now() + interval '5 minutes'
           end
     where user_id = v_linha.user_id and tipo = v_linha.tipo;
  end if;

  return jsonb_build_object('decision', 'continue');
end;
$$;

-- Ten seconds, enough for the owner's own request, in which the sign-in service does not hold this account by the wrong passwords
-- of strangers. Only for a network the account already completed a sign-in from (9843), only while
-- it is held, only by the server.
create or replace function public.fn_let_known_network_in(p_email text, p_hash text)
returns void language sql security definer set search_path = '' as $$
  update public.auth_tentativas t
     set passe_ate = now() + interval '10 seconds'
    from auth.users u
   where lower(u.email) = lower(p_email) and t.user_id = u.id and t.tipo = 'senha' and t.bloqueado_ate > now()
     and public.fn_network_is_known(p_email, p_hash);
$$;
revoke execute on function public.fn_let_known_network_in(text, text) from public, anon, authenticated;
grant execute on function public.fn_let_known_network_in(text, text) to service_role;

-- One counter, not two: 9791 covers the password and the second factor, so the earlier brake of the
-- second factor alone (9846) goes. It never came out in a release.
drop function if exists public.fn_mfa_verification_attempt(jsonb);
drop table if exists public.auth_mfa_attempts;

notify pgrst, 'reload schema';
