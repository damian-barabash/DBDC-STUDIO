-- Явные права для Data API (в этом проекте таблицы не открываются ролям автоматически).
-- Доступ клиента всё равно режут RLS-политики и триггеры-охранники.
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;
revoke all on public.audit_log from authenticated;
grant select on public.audit_log to authenticated;
revoke all on public.ai_cache from authenticated;
revoke insert, update, delete on public.ai_usage, public.alerts, public.post_targets, public.metric_snapshots, public.account_snapshots, public.settings from authenticated;
revoke insert, delete on public.accounts, public.profiles from authenticated;
grant execute on all functions in schema public to service_role;
