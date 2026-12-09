-- Файлы бакета vulyk-media старше 3 дней, на которые не ссылается ни один пост (path / preview / poster).
-- Вызывает только сервисная роль (синхронизация), удаление идёт через Storage API.
create or replace function public.vulyk_media_orphans() returns table(name text)
language sql stable security definer set search_path = public, storage as $$
  select o.name from storage.objects o
  where o.bucket_id = 'vulyk-media' and o.created_at < now() - interval '3 days'
    and not exists (
      select 1 from public.posts p, jsonb_array_elements(p.media) m
      where o.name in (m->>'path', m->>'preview', m->>'poster')
    )
  limit 500;
$$;
revoke all on function public.vulyk_media_orphans() from public, anon, authenticated;
grant execute on function public.vulyk_media_orphans() to service_role;
