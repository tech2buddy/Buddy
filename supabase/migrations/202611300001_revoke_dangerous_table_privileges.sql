-- Security hardening, 30 November 2026.
--
-- 1. TRUNCATE bypasses row-level security. The project's default privileges granted
--    TRUNCATE, TRIGGER, REFERENCES and MAINTAIN on new tables to anon and authenticated,
--    which let any signed-in student empty public.profiles for every student.
--    Revoke them from every existing table and from future tables.
-- 2. public.rls_auto_enable() is an event-trigger helper. It must not be callable
--    through the API by anon or authenticated users.

do $$
declare
  t record;
begin
  for t in
    select format('%I.%I', schemaname, tablename) as qualified
    from pg_tables
    where schemaname in ('public', 'private')
  loop
    execute format('revoke truncate, trigger, references, maintain on table %s from anon, authenticated', t.qualified);
  end loop;
end
$$;

alter default privileges for role postgres in schema public
  revoke truncate, trigger, references, maintain on tables from anon, authenticated;

revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
