-- Своё Meta-приложение (VULYK DBDC): Facebook-страницы, Instagram и Threads напрямую через Graph API.
-- + единый инбокс: комментарии и личные сообщения в одной ленте.

-- ───────────── Аккаунты Meta ─────────────
alter table public.accounts drop constraint if exists accounts_provider_check;
alter table public.accounts add constraint accounts_provider_check check (provider in ('escendo', 'zernio', 'meta'));
-- служебные данные провайдера: у Instagram — id связанной страницы
alter table public.accounts add column if not exists meta jsonb not null default '{}'::jsonb;

create or replace function public.guard_accounts() returns trigger language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.escendo_id is distinct from old.escendo_id or new.platform is distinct from old.platform
     or new.provider is distinct from old.provider or new.avatar_url is distinct from old.avatar_url
     or new.handle is distinct from old.handle or new.status is distinct from old.status
     or new.followers is distinct from old.followers or new.hidden is distinct from old.hidden
     or new.meta is distinct from old.meta then
    raise exception 'forbidden: this change needs PIN';
  end if;
  return new;
end $$;

-- Токены: только сервер. Шифруются в Edge Function (AES-GCM, ключ в секрете VULYK_TOKEN_KEY).
create table if not exists public.account_tokens (
  account_id uuid primary key references public.accounts on delete cascade,
  token_enc text not null,
  expires_at timestamptz,
  refreshed_at timestamptz not null default now()
);
alter table public.account_tokens enable row level security;
revoke all on public.account_tokens from anon, authenticated;

-- Одноразовые state для OAuth (защита от подмены входа), живут 15 минут
create table if not exists public.oauth_states (
  state text primary key,
  kind text not null check (kind in ('facebook', 'threads')),
  admin_id uuid,
  admin_email text,
  return_url text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
alter table public.oauth_states enable row level security;
revoke all on public.oauth_states from anon, authenticated;

-- ───────────── Публикация через Meta ─────────────
alter table public.posts add column if not exists meta_sent boolean not null default false;
-- состояние отправки цели (контейнеры Instagram/Threads, попытки); null — цель другого провайдера
alter table public.post_targets add column if not exists ext_state jsonb;
alter table public.post_targets add column if not exists next_try_at timestamptz;
create index if not exists post_targets_meta_queue on public.post_targets(next_try_at)
  where ext_state is not null and status in ('queued', 'processing');
create index if not exists post_targets_ext on public.post_targets(ext_target_id);

create or replace function public.guard_posts() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    if new.status not in ('draft','pending_approval') or new.escendo_post_id is not null or new.zernio_post_id is not null
       or new.meta_sent or new.approved_by is not null or new.external then
      raise exception 'forbidden: publish only through PIN';
    end if;
    new.created_by := auth.uid();
    return new;
  end if;
  if old.status not in ('draft','pending_approval','rejected') then
    raise exception 'forbidden: post already sent';
  end if;
  if new.status not in ('draft','pending_approval') or new.escendo_post_id is distinct from old.escendo_post_id
     or new.zernio_post_id is distinct from old.zernio_post_id or new.meta_sent is distinct from old.meta_sent
     or new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at
     or new.created_by is distinct from old.created_by or new.external is distinct from old.external
     or new.published_at is distinct from old.published_at then
    raise exception 'forbidden: publish only through PIN';
  end if;
  if new.status = 'pending_approval' and old.status <> 'pending_approval' then
    new.reject_reason := null;
  end if;
  return new;
end $$;

-- ───────────── Инбокс ─────────────
create table if not exists public.inbox_items (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts on delete cascade,
  platform text not null,
  kind text not null check (kind in ('comment', 'dm', 'mention')),
  ext_id text not null,                 -- id комментария / сообщения на площадке
  parent_ext_id text,                   -- на какой комментарий это ответ
  thread_key text not null,             -- 'post:<id медиа>' или 'dm:<id собеседника>'
  post_ext_id text,
  post_text text,
  post_permalink text,
  post_thumb text,
  author_id text,
  author_name text,
  author_avatar text,
  text text,
  attachments jsonb not null default '[]'::jsonb,
  permalink text,
  from_me boolean not null default false,
  sent_by uuid references public.profiles on delete set null,
  hidden boolean not null default false,
  deleted boolean not null default false,
  created_at timestamptz not null,
  received_at timestamptz not null default now(),
  read_by uuid[] not null default '{}',
  unique (account_id, ext_id)
);
create index if not exists inbox_items_created on public.inbox_items(created_at desc);
create index if not exists inbox_items_thread on public.inbox_items(account_id, thread_key, created_at);

-- «Готово» по диалогу (общий для всех админов)
create table if not exists public.inbox_threads (
  account_id uuid not null references public.accounts on delete cascade,
  thread_key text not null,
  done_at timestamptz,
  done_by uuid references public.profiles on delete set null,
  primary key (account_id, thread_key)
);

alter table public.inbox_items enable row level security;
alter table public.inbox_threads enable row level security;
create policy inbox_items_read on public.inbox_items for select using (public.is_admin());
create policy inbox_threads_read on public.inbox_threads for select using (public.is_admin());
revoke insert, update, delete on public.inbox_items from authenticated;
grant select on public.inbox_items to authenticated;
revoke insert, update, delete on public.inbox_threads from authenticated;
grant select on public.inbox_threads to authenticated;
grant all on public.inbox_items, public.inbox_threads, public.account_tokens, public.oauth_states to service_role;

create or replace function public.mark_inbox_read(p_ids uuid[]) returns void
language sql security definer set search_path = public as $$
  update public.inbox_items set read_by = array_append(read_by, auth.uid())
   where id = any(p_ids) and not (auth.uid() = any(read_by)) and public.is_admin();
$$;
revoke all on function public.mark_inbox_read(uuid[]) from public, anon;
grant execute on function public.mark_inbox_read(uuid[]) to authenticated;

create or replace function public.set_inbox_done(p_account uuid, p_thread text, p_done boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  insert into public.inbox_threads(account_id, thread_key, done_at, done_by)
  values (p_account, p_thread, case when p_done then now() end, case when p_done then auth.uid() end)
  on conflict (account_id, thread_key) do update set done_at = excluded.done_at, done_by = excluded.done_by;
end $$;
revoke all on function public.set_inbox_done(uuid, text, boolean) from public, anon;
grant execute on function public.set_inbox_done(uuid, text, boolean) to authenticated;

-- Новое сообщение снова открывает диалог, помеченный «Готово»
create or replace function public.inbox_reopen() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not new.from_me then
    update public.inbox_threads set done_at = null, done_by = null
     where account_id = new.account_id and thread_key = new.thread_key and done_at is not null and done_at < new.created_at;
  end if;
  return new;
end $$;
drop trigger if exists inbox_items_reopen on public.inbox_items;
create trigger inbox_items_reopen after insert on public.inbox_items for each row execute function public.inbox_reopen();

-- Живые обновления в панели
do $$ begin
  alter publication supabase_realtime add table public.inbox_items;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.inbox_threads;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ───────────── Расписание ─────────────
-- Очередь публикаций Meta: раз в минуту, но запрос уходит только если есть что отправлять
select cron.schedule('vulyk-meta-tick', '* * * * *', $$
  select net.http_post(
    url := 'https://ynyhdcdfjgnkjzbjbfmx.supabase.co/functions/v1/vulyk-sync',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'vulyk_cron_secret')),
    body := '{"mode":"tick"}'::jsonb,
    timeout_milliseconds := 150000
  )
  where exists (select 1 from public.post_targets
                 where ext_state is not null and status in ('queued','processing') and next_try_at <= now());
$$);

-- Инбокс: опрос комментариев и сообщений раз в 10 минут (вебхуки приходят сразу, опрос — страховка)
select cron.schedule('vulyk-inbox', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://ynyhdcdfjgnkjzbjbfmx.supabase.co/functions/v1/vulyk-sync',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'vulyk_cron_secret')),
    body := '{"mode":"inbox"}'::jsonb,
    timeout_milliseconds := 150000
  )
  where exists (select 1 from public.accounts where provider = 'meta' and status is distinct from 'disconnected');
$$);

-- Чистка старых state
select cron.schedule('vulyk-oauth-cleanup', '41 4 * * *', $$
  delete from public.oauth_states where created_at < now() - interval '1 day';
$$);
