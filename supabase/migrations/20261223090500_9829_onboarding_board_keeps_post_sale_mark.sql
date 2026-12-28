-- manifest: Replacing the board during onboarding keeps the post-sale mark (a won deal stays won) on the columns that survive.

create or replace function public.fn_aplicar_quadro_do_onboarding(
  p_organization_id uuid,
  p_pipeline_id uuid,
  p_nome text,
  p_slug text,
  p_etapas jsonb
) returns jsonb
  language plpgsql
  security definer
  set search_path to 'public', 'pg_temp'
as $$
declare
  v_negocios bigint;
  v_fontes bigint;
  v_criadas bigint;
  v_marcadas_slugs text[];
  v_marcadas_nomes text[];
  v_desmarcadas_slugs text[];
begin
  -- O funil é DESTA organização? A função roda como `postgres` e passa por cima
  -- da RLS; o filtro de tenant é responsabilidade dela.
  perform 1 from public.crm_pipelines
   where id = p_pipeline_id and organization_id = p_organization_id;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'funil_nao_encontrado');
  end if;

  select count(*) into v_negocios
    from public.crm_leads
   where pipeline_id = p_pipeline_id
     and organization_id = p_organization_id;

  if v_negocios > 0 then
    return jsonb_build_object('ok', false, 'motivo', 'funil_com_negocios', 'quantos', v_negocios);
  end if;

  -- ON DELETE CASCADE: sem esta recusa, trocar as colunas apaga a fonte inteira.
  select count(*) into v_fontes
    from public.webhook_sources w
    join public.crm_stages s on s.id = w.default_stage_id
   where s.pipeline_id = p_pipeline_id;

  if v_fontes > 0 then
    return jsonb_build_object('ok', false, 'motivo', 'etapa_em_uso_por_webhook', 'quantos', v_fontes);
  end if;

  -- The columns are replaced, so the post-sale mark of a column the new board keeps
  -- (same technical slug or same name) has to be read before the old ones go.
  select array_agg(slug), array_agg(name) into v_marcadas_slugs, v_marcadas_nomes
    from public.crm_stages
   where pipeline_id = p_pipeline_id
     and organization_id = p_organization_id
     and keeps_won;
  select array_agg(slug) into v_desmarcadas_slugs
    from public.crm_stages
   where pipeline_id = p_pipeline_id
     and organization_id = p_organization_id
     and keeps_won = false;

  delete from public.crm_stages
   where pipeline_id = p_pipeline_id
     and organization_id = p_organization_id;

  insert into public.crm_stages
    (organization_id, pipeline_id, name, slug, position, is_won, is_lost, agent_stage_hint, keeps_won)
  select p_organization_id,
         p_pipeline_id,
         e->>'nome',
         e->>'slug',
         (e->>'position')::numeric,
         coalesce((e->>'is_won')::boolean, false),
         coalesce((e->>'is_lost')::boolean, false),
         nullif(e->>'agent_stage_hint', ''),
         case
           when coalesce((e->>'is_won')::boolean, false) or coalesce((e->>'is_lost')::boolean, false) then null
           when coalesce((e->>'keeps_won')::boolean, false)
             or coalesce(e->>'slug' = any(v_marcadas_slugs), false)
             or coalesce(e->>'nome' = any(v_marcadas_nomes), false) then true
           when e->>'keeps_won' = 'false'
             or coalesce(e->>'slug' = any(v_desmarcadas_slugs), false) then false
         end
    from jsonb_array_elements(p_etapas) as e;
  get diagnostics v_criadas = row_count;

  update public.crm_pipelines
     set name = p_nome,
         slug = p_slug,
         updated_at = now()
   where id = p_pipeline_id
     and organization_id = p_organization_id;

  return jsonb_build_object('ok', true, 'etapas', v_criadas);
end$$;

-- TRÊS origens de EXECUTE, e medi as três antes de escrever esta lista — com o
-- revoke de `public, anon` apenas, `has_function_privilege` ainda respondia
-- `authenticated, service_role`:
--
--   (A) o grant que o Postgres dá a PUBLIC ao criar qualquer função;
--   (B) `ALTER DEFAULT PRIVILEGES ... GRANT ALL ON FUNCTIONS TO anon` (baseline);
--   (C) a irmã dela, `... TO authenticated` (baseline, linha seguinte).
--
-- Nenhum dos revokes remove os outros dois. E aqui (C) é a perigosa, não (B):
-- esta função é SECURITY DEFINER, roda como `postgres` por cima da RLS e recebe
-- `p_organization_id` como ARGUMENTO. Executável por `authenticated`, qualquer
-- usuário logado de qualquer tenant poderia reescrever o funil de OUTRA
-- organização passando o id dela — exatamente a classe de furo que a 0149
-- fechou. O invariante `hardening-definer-varredura` reprova definer volátil
-- alcançável por `authenticated` fora da allowlist, e esta não entra nela.
revoke execute on function public.fn_aplicar_quadro_do_onboarding(uuid, uuid, text, text, jsonb)
  from public, anon, authenticated;
-- Só o service role: o único chamador é a Server Action do onboarding, que já
-- resolveu a organização do cookie de sessão. Quem não precisa não recebe.
grant execute on function public.fn_aplicar_quadro_do_onboarding(uuid, uuid, text, text, jsonb)
  to service_role;
