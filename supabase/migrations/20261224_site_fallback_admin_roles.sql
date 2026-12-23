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
