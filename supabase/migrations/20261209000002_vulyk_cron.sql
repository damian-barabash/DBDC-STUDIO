-- Группы удаляются только через vulyk-admin (PIN); создавать/переименовывать/сортировать можно напрямую
drop policy if exists groups_all on public.groups;
create policy groups_read on public.groups for select using (public.is_admin());
create policy groups_insert on public.groups for insert with check (public.is_admin());
create policy groups_update on public.groups for update using (public.is_admin()) with check (public.is_admin());

-- Синхронизация с Escendo каждые 2 часа (Escendo сам обновляет цифры раз в несколько часов)
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Секрет cron хранится в Vault (значение кладётся отдельно, не в git):
--   select vault.create_secret('<secret>', 'vulyk_cron_secret');
select cron.schedule('vulyk-sync', '7 */2 * * *', $$
  select net.http_post(
    url := 'https://ynyhdcdfjgnkjzbjbfmx.supabase.co/functions/v1/vulyk-sync',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'vulyk_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);

-- Чистка: кэш ИИ старше 30 дней, снимки статистики старше 180 дней
select cron.schedule('vulyk-cleanup', '23 3 * * *', $$
  delete from public.ai_cache where created_at < now() - interval '30 days';
  delete from public.metric_snapshots where taken_at < now() - interval '180 days';
$$);
