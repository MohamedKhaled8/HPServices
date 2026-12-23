-- Safety copy of the site's Firestore data, used while Firestore's free daily quota is used up.
-- Paste the whole file into Supabase > SQL Editor > Run. It is safe to run more than once.
--
-- The site never touches these tables directly: it calls site_read / site_write, which check who is
-- asking (the signed-in Firebase user) and what they may see. Student passwords are never kept here.

create table if not exists public.site_docs (
  path text primary key,
  parent text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists site_docs_parent_id_idx on public.site_docs (parent, id);
create index if not exists site_docs_student_idx on public.site_docs ((data ->> 'studentId'), parent);

-- One row: which database the site is using now.
create table if not exists public.site_state (
  only_row boolean primary key default true check (only_row),
  mode text not null default 'off' check (mode in ('off', 'firebase', 'supabase')),
  reason text not null default '',
  since timestamptz not null default now(),
  checked_at timestamptz not null default 'epoch',
  copied_at timestamptz
);
insert into public.site_state (only_row) values (true) on conflict do nothing;

-- Changes made while on Supabase, waiting to be written to Firestore in the same order.
create table if not exists public.site_outbox (
  seq bigint generated always as identity primary key,
  uid text,
  ops jsonb not null,
  created_at timestamptz not null default now()
);

-- Write ids already applied, so a repeated send is not counted twice.
create table if not exists public.site_seen (
  rid text primary key,
  at timestamptz not null default now()
);
create index if not exists site_seen_at_idx on public.site_seen (at);

alter table public.site_docs enable row level security;
alter table public.site_state enable row level security;
alter table public.site_outbox enable row level security;
alter table public.site_seen enable row level security;
revoke all on public.site_docs, public.site_state, public.site_outbox, public.site_seen from anon, authenticated;
grant all on public.site_docs, public.site_state, public.site_outbox, public.site_seen to service_role;

-- ───────────── who is asking ─────────────

create or replace function public.site_claims() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;

create or replace function public.site_uid() returns text
language sql stable set search_path = '' as $$
  select case when c ->> 'iss' = 'https://securetoken.google.com/hpservices-29a44' then nullif(c ->> 'sub', '') end
  from (select public.site_claims() as c) s
$$;

create or replace function public.site_is_admin(p_uid text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(public.site_claims() ->> 'role' = 'service_role', false)
    or exists (select 1 from public.site_docs where path = 'admins/' || p_uid)
$$;

-- ───────────── stored values: ordering and comparison the way Firestore does it ─────────────
-- Dates are stored as {"__ts": microseconds}.

create or replace function public.site_rank(v jsonb) returns int
language sql immutable parallel safe set search_path = '' as $$
  select case jsonb_typeof(v)
    when 'null' then 0 when 'boolean' then 1 when 'number' then 2
    when 'string' then 4 when 'array' then 6
    when 'object' then case when v ? '__ts' then 3 else 7 end
  end
$$;

create or replace function public.site_num(v jsonb) returns numeric
language sql immutable parallel safe set search_path = '' as $$
  select case jsonb_typeof(v)
    when 'number' then (v #>> '{}')::numeric
    when 'boolean' then case when v = 'true'::jsonb then 1 else 0 end
    when 'object' then case when v ? '__ts' then (v ->> '__ts')::numeric else 0 end
    else 0
  end
$$;

create or replace function public.site_txt(v jsonb) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case when jsonb_typeof(v) = 'string' then v #>> '{}' else '' end
$$;

-- ───────────── applying changes ─────────────

create or replace function public.site_is_map(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(v) = 'object' and not (v ? '__ts') and not (v ? '__op') and v <> '{}'::jsonb
$$;

-- Turns "now", "add 1", "add to list" into a plain value.
create or replace function public.site_value(v jsonb, old jsonb, now_us bigint) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  op text; item jsonb; res jsonb; k text;
begin
  if jsonb_typeof(v) <> 'object' then return v; end if;
  op := v ->> '__op';
  if op is null then
    if not public.site_is_map(v) then return v; end if;
    res := '{}'::jsonb;
    for k, item in select key, value from jsonb_each(v) loop
      res := res || jsonb_build_object(k, public.site_value(item, null, now_us));
    end loop;
    return res;
  end if;
  if op = 'now' then return jsonb_build_object('__ts', now_us); end if;
  if op = 'inc' then
    return to_jsonb((case when jsonb_typeof(old) = 'number' then (old #>> '{}')::numeric else 0 end) + (v ->> 'n')::numeric);
  end if;
  if op = 'union' then
    res := case when jsonb_typeof(old) = 'array' then old else '[]'::jsonb end;
    for item in select value from jsonb_array_elements(v -> 'v') loop
      if not exists (select 1 from jsonb_array_elements(res) e where e.value = item) then
        res := res || jsonb_build_array(item);
      end if;
    end loop;
    return res;
  end if;
  if op = 'remove' then
    if jsonb_typeof(old) <> 'array' or old is null then return '[]'::jsonb; end if;
    return coalesce((
      select jsonb_agg(e.value order by e.ordinality)
      from jsonb_array_elements(old) with ordinality e
      where not exists (select 1 from jsonb_array_elements(v -> 'v') r where r.value = e.value)
    ), '[]'::jsonb);
  end if;
  raise exception 'invalid-argument: %', op;
end $$;

create or replace function public.site_merge(old jsonb, patch jsonb, now_us bigint) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  res jsonb; k text; item jsonb;
begin
  res := case when jsonb_typeof(old) = 'object' and not (old ? '__ts') then old else '{}'::jsonb end;
  for k, item in select key, value from jsonb_each(patch) loop
    if jsonb_typeof(item) = 'object' and item ->> '__op' = 'delete' then
      res := res - k;
    elsif public.site_is_map(item) then
      res := res || jsonb_build_object(k, public.site_merge(res -> k, item, now_us));
    else
      res := res || jsonb_build_object(k, public.site_value(item, res -> k, now_us));
    end if;
  end loop;
  return res;
end $$;

-- Writes one "a.b.c" field and leaves its neighbours alone.
create or replace function public.site_put(old jsonb, keys text[], v jsonb, now_us bigint) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  res jsonb := case when jsonb_typeof(old) = 'object' and not (old ? '__ts') then old else '{}'::jsonb end;
begin
  if array_length(keys, 1) = 1 then
    if jsonb_typeof(v) = 'object' and v ->> '__op' = 'delete' then return res - keys[1]; end if;
    return res || jsonb_build_object(keys[1], public.site_value(v, res -> keys[1], now_us));
  end if;
  return res || jsonb_build_object(keys[1], public.site_put(res -> keys[1], keys[2:], v, now_us));
end $$;

-- ───────────── permissions ─────────────

create or replace function public.site_can_write(p_path text, p_uid text, p_admin boolean, p_old jsonb, p_new jsonb)
returns boolean
language plpgsql stable set search_path = '' as $$
declare
  root text := split_part(p_path, '/', 1);
begin
  if root = 'admins' then return coalesce(public.site_claims() ->> 'role' = 'service_role', false); end if;
  if p_admin then return true; end if;
  if p_uid is null or p_new is null then return false; end if;
  if root = 'students' then return p_path = 'students/' || p_uid; end if;
  if root = 'serviceRequests' or root like 'serviceRequests\_%' then
    return coalesce(coalesce(p_old, p_new) ->> 'studentId', '') = p_uid;
  end if;
  -- Counters every student's own request moves, and questions the assistant could not answer.
  return p_path in ('metadata/requests_stats', 'configs/platformStats') or root = 'chatbot_unanswered';
end $$;

-- Which entries of a collection the asker may see, as a condition for site_read.
create or replace function public.site_read_filter(p_parent text, p_uid text, p_admin boolean) returns text
language plpgsql stable set search_path = '' as $$
declare
  root text := split_part(p_parent, '/', 1);
  code_requests text;
begin
  if p_admin then return 'true'; end if;
  if p_parent in ('news', 'config', 'configs', 'serviceSettings', 'metadata') then return 'true'; end if;
  if p_uid is null then return 'false'; end if;
  if root in ('assignments', 'chatbot_knowledge', 'chatbot_unanswered') then return 'true'; end if;
  if p_parent = 'admins' then return format('id = %L', p_uid); end if;
  if p_parent = 'students' then
    return format('(id = %L or (lower(data ->> ''email'') = %L))', p_uid, coalesce(lower(public.site_claims() ->> 'email'), chr(1)));
  end if;
  -- A student sees the payment code of their own request.
  code_requests := case p_parent
    when 'digitalTransformationCodes' then 'serviceRequests_7/'
    when 'electronicPaymentCodes' then 'serviceRequests_4/' end;
  if code_requests is not null then
    return format('exists (select 1 from public.site_docs r where r.path = %L || (d.data ->> ''requestId'') and r.data ->> ''studentId'' = %L)',
      code_requests, p_uid);
  end if;
  return format('data ->> ''studentId'' = %L', p_uid);
end $$;

-- ───────────── reading ─────────────

create or replace function public.site_condition(w jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare
  x text; op text := w ->> 'o'; v jsonb := w -> 'v'; parts text[]; item jsonb;
begin
  if w ? 'or' or w ? 'and' then
    for item in select value from jsonb_array_elements(coalesce(w -> 'or', w -> 'and')) loop
      parts := parts || public.site_condition(item);
    end loop;
    if parts is null then return 'true'; end if;
    return '(' || array_to_string(parts, case when w ? 'or' then ' or ' else ' and ' end) || ')';
  end if;
  x := case when w ->> 'f' = '__name__' then 'to_jsonb(id)'
    else format('(data #> %L::text[])', string_to_array(w ->> 'f', '.')) end;
  case op
    when '==' then return format('%s = %L::jsonb', x, v);
    when '!=' then return format('(%s <> %L::jsonb and %s <> ''null''::jsonb)', x, v, x);
    when 'in' then
      return format('%s in (select value from jsonb_array_elements(%L::jsonb))', x, v);
    when 'array-contains' then
      return format('(jsonb_typeof(%s) = ''array'' and %s @> %L::jsonb)', x, x, jsonb_build_array(v));
    when 'array-contains-any' then
      for item in select value from jsonb_array_elements(v) loop
        parts := parts || format('%s @> %L::jsonb', x, jsonb_build_array(item));
      end loop;
      return format('(jsonb_typeof(%s) = ''array'' and (%s))', x, coalesce(array_to_string(parts, ' or '), 'false'));
    when '<', '<=', '>', '>=' then
      if public.site_rank(v) = 4 then
        return format('(public.site_rank(%s) = 4 and public.site_txt(%s) collate "C" %s %L)', x, x, op, v #>> '{}');
      end if;
      return format('(public.site_rank(%s) = %s and public.site_num(%s) %s %s)', x, public.site_rank(v), x, op, public.site_num(v));
    else raise exception 'invalid-argument: operator %', op;
  end case;
end $$;

create or replace function public.site_read_one(q jsonb, p_uid text, p_admin boolean) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_parent text := q ->> 'parent';
  v_filter text; v_where text; v_order text := ''; v_key text; v_dir text := 'asc';
  v_x text; v_cursor jsonb := q -> 'after'; v_sql text; v_docs jsonb; v_tag text; v_n bigint; item jsonb;
begin
  if q ? 'path' then v_parent := regexp_replace(q ->> 'path', '/[^/]+$', ''); end if;
  v_filter := public.site_read_filter(v_parent, p_uid, p_admin);

  -- Signing in with a national ID or phone happens before the asker is known. They get the
  -- account's email to sign in with, and nothing else.
  if v_parent = 'students' and p_uid is null and not p_admin and not (q ? 'count') and (q ->> 'limit') = '1'
     and jsonb_array_length(coalesce(q -> 'where', '[]')) = 1 and q -> 'where' -> 0 ->> 'o' = '==' then
    execute format('select jsonb_agg(jsonb_build_object(''p'', path, ''d'', jsonb_build_object(''email'', data -> ''email'')))
      from (select path, data from public.site_docs d where parent = ''students'' and %s limit 1) s',
      public.site_condition(q -> 'where' -> 0)) into v_docs;
    return jsonb_build_object('docs', coalesce(v_docs, '[]'::jsonb));
  end if;

  if q ? 'path' then
    v_where := format('path = %L', q ->> 'path');
  else
    v_where := format('parent = %L', v_parent);
    for item in select value from jsonb_array_elements(coalesce(q -> 'where', '[]')) loop
      v_where := v_where || ' and ' || public.site_condition(item);
    end loop;
  end if;
  v_where := v_where || ' and ' || v_filter;

  if q ? 'count' then
    execute 'select count(*) from public.site_docs d where ' || v_where into v_n;
    return jsonb_build_object('count', v_n);
  end if;

  for item in select value from jsonb_array_elements(coalesce(q -> 'order', '[]')) loop
    v_dir := case when item ->> 1 = 'desc' then 'desc' else 'asc' end;
    if item ->> 0 = '__name__' then exit; end if;
    v_x := format('(data #> %L::text[])', string_to_array(item ->> 0, '.'));
    v_where := v_where || format(' and %s is not null', v_x);
    v_order := v_order || format('public.site_rank(%1$s) %2$s, public.site_num(%1$s) %2$s, public.site_txt(%1$s) collate "C" %2$s, ', v_x, v_dir);
    v_key := v_x;
  end loop;
  if v_cursor is not null then
    if jsonb_array_length(coalesce(q -> 'order', '[]')) > 1 then raise exception 'invalid-argument: cursor'; end if;
    if v_key is null then
      v_where := v_where || format(' and id collate "C" %s %L', case v_dir when 'desc' then '<' else '>' end, v_cursor ->> 'id');
    else
      v_where := v_where || format(
        ' and (public.site_rank(%1$s), public.site_num(%1$s), public.site_txt(%1$s) collate "C", id collate "C") %2$s (%3$s, %4$s, %5$L collate "C", %6$L collate "C")',
        v_key, case v_dir when 'desc' then '<' else '>' end,
        public.site_rank(v_cursor -> 'v'), public.site_num(v_cursor -> 'v'), public.site_txt(v_cursor -> 'v'), v_cursor ->> 'id');
    end if;
  end if;
  v_order := v_order || format('id collate "C" %s', v_dir);

  v_sql := format('select path, data, updated_at, row_number() over (order by %s) as n from public.site_docs d where %s order by n', v_order, v_where);
  if q ? 'limit' then v_sql := v_sql || format(' limit %s', (q ->> 'limit')::int); end if;

  -- The tag changes when any entry in the answer changes; a repeated ask then costs a few bytes.
  execute format('select md5(coalesce(string_agg(path || updated_at::text, '','' order by n), '''')) from (%s) s', v_sql) into v_tag;
  if q ->> 'tag' = v_tag then return jsonb_build_object('tag', v_tag, 'same', true); end if;
  execute format('select jsonb_agg(jsonb_build_object(''p'', path, ''d'', data) order by n) from (%s) s', v_sql) into v_docs;
  return jsonb_build_object('tag', v_tag, 'docs', coalesce(v_docs, '[]'::jsonb));
end $$;

create or replace function public.site_read(queries jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid text := public.site_uid();
  v_admin boolean := public.site_is_admin(v_uid);
  v_out jsonb := '[]'::jsonb; q jsonb;
begin
  for q in select value from jsonb_array_elements(queries) loop
    v_out := v_out || jsonb_build_array(public.site_read_one(q, v_uid, v_admin));
  end loop;
  return jsonb_build_object('mode', (select mode from public.site_state), 'results', v_out);
end $$;

create or replace function public.site_mode() returns text
language sql stable security definer set search_path = '' as $$ select mode from public.site_state $$;

-- ───────────── writing ─────────────

-- p_kind: 'live'   = the site is on Supabase; keep the change here and queue it for Firestore.
--         'mirror' = Firestore already has it; only bring the copy up to date.
create or replace function public.site_write(ops jsonb, rid text, p_kind text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid text := public.site_uid();
  v_admin boolean := public.site_is_admin(v_uid);
  v_mode text; v_now bigint; v_at timestamptz := clock_timestamp();
  op jsonb; v_path text; v_old jsonb; v_new jsonb; v_kind text; k text; item jsonb;
begin
  -- Held until commit, so the site cannot switch back in the middle of a change.
  select mode into v_mode from public.site_state for share;
  if p_kind not in ('live', 'mirror') then raise exception 'invalid-argument: kind'; end if;
  if v_mode = 'off' or (p_kind = 'live' and v_mode <> 'supabase') then
    return jsonb_build_object('mode', v_mode, 'ok', false);
  end if;
  insert into public.site_seen (rid) values (site_write.rid) on conflict do nothing;
  if not found then return jsonb_build_object('mode', v_mode, 'ok', true); end if;

  v_now := (extract(epoch from v_at) * 1000000)::bigint;
  for op in select value from jsonb_array_elements(ops) loop
    v_path := op ->> 'p'; v_kind := op ->> 't'; v_new := null;
    if v_path !~ '^[^/]+/[^/]+(/[^/]+/[^/]+)*$' then raise exception 'invalid-argument: path'; end if;
    select data into v_old from public.site_docs where path = v_path for update;
    if not found then v_old := null; end if;

    if v_kind = 'set' then v_new := public.site_merge('{}'::jsonb, op -> 'd', v_now);
    elsif v_kind = 'merge' then v_new := public.site_merge(v_old, op -> 'd', v_now);
    elsif v_kind = 'update' then
      if v_old is null then
        -- A copy that has not reached this entry yet: the next comparison brings it in.
        if p_kind = 'mirror' then continue; end if;
        raise exception 'not-found: %', v_path;
      end if;
      v_new := v_old;
      for k, item in select key, value from jsonb_each(op -> 'd') loop
        v_new := public.site_put(v_new, string_to_array(k, '.'), item, v_now);
      end loop;
    elsif v_kind <> 'delete' then raise exception 'invalid-argument: %', v_kind;
    end if;

    -- "is not true" also refuses an unknown answer.
    if public.site_can_write(v_path, v_uid, v_admin, v_old, v_new) is not true then
      raise exception 'permission-denied: %', v_path;
    end if;
    if v_kind = 'delete' then
      delete from public.site_docs where path = v_path;
    else
      insert into public.site_docs (path, parent, id, data, updated_at)
      values (v_path, regexp_replace(v_path, '/[^/]+$', ''), regexp_replace(v_path, '^.*/', ''), v_new - 'password', clock_timestamp())
      on conflict (path) do update set data = excluded.data, updated_at = excluded.updated_at;
    end if;
  end loop;

  if p_kind = 'live' then insert into public.site_outbox (uid, ops) values (v_uid, jsonb_build_object('at', v_now, 'ops', ops)); end if;
  return jsonb_build_object('mode', v_mode, 'ok', true);
end $$;

-- ───────────── switching, only from the site's server ─────────────

create or replace function public.site_switch(p_mode text, p_reason text default '') returns text
language plpgsql security definer set search_path = '' as $$
declare v_mode text;
begin
  select mode into v_mode from public.site_state for update;
  if v_mode = p_mode then return v_mode; end if;
  -- Back to Firestore only when every change made here has been written there.
  if v_mode = 'supabase' and p_mode = 'firebase' and exists (select 1 from public.site_outbox) then return v_mode; end if;
  update public.site_state set mode = p_mode, reason = p_reason, since = now() where only_row;
  delete from public.site_seen where at < now() - interval '3 days';
  return p_mode;
end $$;

-- True for one caller at most every p_seconds, so many open pages do not all run the same check.
create or replace function public.site_claim_check(p_seconds int) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.site_state set checked_at = now() where checked_at < now() - make_interval(secs => p_seconds);
  return found;
end $$;

-- True once a day: the comparison with Firestore costs reads, so nobody can run it over and over.
create or replace function public.site_claim_compare() returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.site_state set copied_at = now() where mode = 'firebase' and copied_at < now() - interval '20 hours';
  return found;
end $$;

-- Copies a batch of Firestore entries as they are.
create or replace function public.site_copy(docs jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  insert into public.site_docs (path, parent, id, data)
  select e.value ->> 'p', regexp_replace(e.value ->> 'p', '/[^/]+$', ''), regexp_replace(e.value ->> 'p', '^.*/', ''), (e.value -> 'd') - 'password'
  from jsonb_array_elements(docs) e
  on conflict (path) do update set data = excluded.data, updated_at = excluded.updated_at
  where public.site_docs.data is distinct from excluded.data;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'site\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
grant execute on function public.site_read(jsonb), public.site_write(jsonb, text, text), public.site_mode() to anon, authenticated;

-- ───────────── admin accounts ─────────────
-- Supabase runs each request as the role named in the sign-in token. Admin tokens carry these names;
-- without a role of that name they are refused. They get a visitor's rights only: who is an admin is
-- still decided from the "admins" list.
do $$
declare r text;
begin
  foreach r in array array['primary_admin', 'telemetry_admin', 'revoked'] loop
    if not exists (select 1 from pg_catalog.pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
    execute format('grant anon to %I', r);
    execute format('grant %I to authenticator', r);
  end loop;
end $$;
