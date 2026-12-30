-- Tries every reference between two tables that carry organization_id, as a signed-in admin of organization A:
-- with a row of A, with a row of B and with an id that does not exist. Read by organization-links-refuse-foreign-ids.test.ts, which
-- rolls everything back. Format checks that block a synthetic row are dropped inside the transaction only.
create temp table row_of(tbl oid, org uuid, data jsonb) on commit drop;
create temp table dropped_check(t text, c text) on commit drop;
create temp table outcome(tbl text, col text, target text, via text, own text, foreign_id text, missing text) on commit drop;

create function pg_temp.value_for(t oid, a pg_attribute, org uuid) returns text language plpgsql as $$
declare chk text; ty text := format_type(a.atttypid, null);
begin
  select pg_get_constraintdef(oid) into chk from pg_constraint
   where conrelid = t and contype = 'c' and conkey = array[a.attnum] and pg_get_constraintdef(oid) ~ '= ANY \(+ARRAY\[' limit 1;
  if chk is not null then return (regexp_match(chk, '''([^'']+)'''))[1]; end if;
  return case
    when a.attname = 'organization_id' then org::text
    when ty = 'uuid' then gen_random_uuid()::text
    when ty in ('text','character varying','citext') then 'x' || substr(md5(random()::text), 1, 12)
    when ty in ('integer','bigint','smallint','numeric','double precision','real') then '1'
    when ty = 'boolean' then 'false'
    when ty = 'date' then current_date::text
    when ty like 'timestamp%' then now()::text
    when ty = 'jsonb' or ty = 'json' then '{}'
    when ty = 'bytea' then '\x' || md5(random()::text)
    when ty = 'vector' then '[' || repeat('0,', a.atttypmod - 1) || '0]'
    when ty like '%[]' then '{}'
    when ty like 'time%' then '10:00'
    when (select typtype from pg_type where oid = a.atttypid) = 'e' then (select enumlabel from pg_enum where enumtypid = a.atttypid order by enumsortorder limit 1)
    else null end;
end $$;

create function pg_temp.make_row(t oid, org uuid) returns jsonb language plpgsql as $$
declare j jsonb; a pg_attribute; f record; cols text := ''; vals text := ''; v text; c text;
begin
  select data into j from row_of x where x.tbl = t and x.org = make_row.org;
  if found then return j; end if;
  insert into row_of values (t, org, null);
  j := '{}';
  for a in select * from pg_attribute where attrelid = t and attnum > 0 and not attisdropped and attgenerated = '' and attidentity = '' order by attnum loop
    if not (a.attname in ('organization_id','id') or (a.attnotnull and not a.atthasdef)) then continue; end if;
    v := null;
    select con.confrelid, (select attname from pg_attribute where attrelid = con.confrelid and attnum = con.confkey[array_position(con.conkey, a.attnum)]) as col
      into f from pg_constraint con where con.contype = 'f' and con.conrelid = t and a.attnum = any(con.conkey) order by array_length(con.conkey,1) limit 1;
    if found and a.attname <> 'organization_id' then
      if f.confrelid = 'auth.users'::regclass then v := '0c000000-0000-4000-8000-0000000000' || right(org::text, 1) || right(org::text, 1);
      elsif f.confrelid <> t then v := pg_temp.make_row(f.confrelid, org) ->> f.col; end if;
    end if;
    v := coalesce(v, pg_temp.value_for(t, a, org));
    cols := cols || ',' || quote_ident(a.attname); vals := vals || ',' || quote_nullable(v);
  end loop;
  execute 'set local session_replication_role = replica';
  loop
    begin
      execute format('insert into %s (%s) values (%s) returning to_jsonb(%s.*)', t::regclass, substr(cols,2), substr(vals,2), (select quote_ident(relname) from pg_class where oid = t)) into j;
      exit;
    exception when check_violation then
      get stacked diagnostics c = constraint_name;
      execute format('alter table %s drop constraint %I', t::regclass, c);
      insert into dropped_check values (t::regclass::text, c);
    end;
  end loop;
  execute 'set local session_replication_role = origin';
  update row_of x set data = j where x.tbl = t and x.org = make_row.org;
  return j;
end $$;

-- The row itself, found by its key and by the value it should have kept.
create function pg_temp.kept(t oid, r jsonb, col text) returns text language sql as $$
  select format('select exists (select 1 from %s where %s and %I = %L)', t::regclass,
    coalesce(string_agg(format('%I = %L', a.attname, r ->> a.attname), ' and '), format('organization_id = %L', r ->> 'organization_id')), col, r ->> col)
    from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = t and i.indisprimary;
$$;

create function pg_temp.attempt(role_name text, dml text, kept text) returns text language plpgsql as $$
declare n int; e text; k boolean := true;
begin
  begin
    perform set_config('request.jwt.claims', '{"sub":"0c000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);
    execute 'set local role ' || role_name;
    execute dml; get diagnostics n = row_count;
    set constraints all immediate;
    reset role;
    -- A table may clear the column before it is stored: then the link was not written.
    execute kept into k;
    raise exception using errcode = 'ZZ001', message = case when n <> 1 then 'no row' when k then 'ok' else 'not stored' end;
  exception when others then
    e := case when sqlstate = 'ZZ001' then sqlerrm else sqlstate || ' ' || left(sqlerrm, 110) end;
  end;
  return e;
end $$;

insert into auth.users(id, email) values ('0c000000-0000-4000-8000-0000000000aa', 'ana@invariant.test'), ('0c000000-0000-4000-8000-0000000000bb', 'bia@invariant.test');
insert into organizations(id, slug, legal_name, display_name) values ('0c000000-0000-4000-8000-00000000000a','lig-a','A','A'),('0c000000-0000-4000-8000-00000000000b','lig-b','B','B');
insert into user_organizations(user_id, organization_id, role, accepted_at) values ('0c000000-0000-4000-8000-0000000000aa','0c000000-0000-4000-8000-00000000000a','admin',now()),('0c000000-0000-4000-8000-0000000000bb','0c000000-0000-4000-8000-00000000000b','admin',now());
insert into row_of select 'public.user_organizations'::regclass, organization_id, to_jsonb(u.*) from user_organizations u where user_id::text like '0c000000%';

do $$
declare f record; la jsonb; pa text; pb text; pm text; k text; org_a uuid := '0c000000-0000-4000-8000-00000000000a'; org_b uuid := '0c000000-0000-4000-8000-00000000000b'; cols text;
begin
  for f in
    with tt as (select c.oid from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped where c.relnamespace = 'public'::regnamespace and c.relkind = 'r')
    select distinct con.conrelid t, con.confrelid r, a.attname col, fa.attname target_col from pg_constraint con, unnest(con.conkey, con.confkey) x(c, fc), pg_attribute a, pg_attribute fa
     where con.contype = 'f' and con.conrelid in (select oid from tt) and con.confrelid in (select oid from tt)
       and a.attrelid = con.conrelid and a.attnum = x.c and fa.attrelid = con.confrelid and fa.attnum = x.fc and a.attname <> 'organization_id' and fa.attname <> 'organization_id'
     order by 1, 3
  loop
    begin
      la := pg_temp.make_row(f.t, org_a);
      pa := pg_temp.make_row(f.r, org_a) ->> f.target_col; pb := pg_temp.make_row(f.r, org_b) ->> f.target_col; pm := gen_random_uuid()::text;
      select string_agg(quote_ident(attname), ',') into cols from pg_attribute where attrelid = f.t and attnum > 0 and not attisdropped and attgenerated = '' and attidentity = '';
      select string_agg(format('%I = %L', a.attname, la ->> a.attname), ' and ') into k from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = f.t and i.indisprimary;
      k := coalesce(k, format('organization_id = %L', org_a));
      insert into outcome values (f.t::regclass::text, f.col, f.r::regclass::text, 'update',
        pg_temp.attempt('authenticated', format('update %s set %I = %L where %s', f.t::regclass, f.col, pa, k), pg_temp.kept(f.t, la || jsonb_build_object(f.col, pa), f.col)),
        pg_temp.attempt('authenticated', format('update %s set %I = %L where %s', f.t::regclass, f.col, pb, k), pg_temp.kept(f.t, la || jsonb_build_object(f.col, pb), f.col)),
        pg_temp.attempt('authenticated', format('update %s set %I = %L where %s', f.t::regclass, f.col, pm, k), pg_temp.kept(f.t, la || jsonb_build_object(f.col, pm), f.col)));
      begin
        execute 'set local session_replication_role = replica'; execute format('delete from %s where %s', f.t::regclass, k); execute 'set local session_replication_role = origin';
        insert into outcome values (f.t::regclass::text, f.col, f.r::regclass::text, 'insert',
          pg_temp.attempt('authenticated', format('insert into %s (%s) select %s from jsonb_populate_record(null::%s, %L::jsonb)', f.t::regclass, cols, cols, f.t::regclass, la || jsonb_build_object(f.col, pa)), pg_temp.kept(f.t, la || jsonb_build_object(f.col, pa), f.col)),
          pg_temp.attempt('authenticated', format('insert into %s (%s) select %s from jsonb_populate_record(null::%s, %L::jsonb)', f.t::regclass, cols, cols, f.t::regclass, la || jsonb_build_object(f.col, pb)), pg_temp.kept(f.t, la || jsonb_build_object(f.col, pb), f.col)),
          pg_temp.attempt('authenticated', format('insert into %s (%s) select %s from jsonb_populate_record(null::%s, %L::jsonb)', f.t::regclass, cols, cols, f.t::regclass, la || jsonb_build_object(f.col, pm)), pg_temp.kept(f.t, la || jsonb_build_object(f.col, pm), f.col)));
        execute 'set local session_replication_role = replica';
        execute format('insert into %s (%s) select %s from jsonb_populate_record(null::%s, %L::jsonb)', f.t::regclass, cols, cols, f.t::regclass, la);
        execute 'set local session_replication_role = origin';
      end;
    exception when others then
      insert into outcome values (f.t::regclass::text, f.col, f.r::regclass::text, 'setup', sqlstate || ' ' || left(sqlerrm, 150), '', '');
      execute 'set local session_replication_role = origin';
    end;
  end loop;
end $$;
