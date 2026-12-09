-- VULYK — внутренний хаб соцсетей DBDC Studio.
-- Все пользователи панели — админы. Важные действия идут только через Edge Function vulyk-admin с PIN.

create extension if not exists pgcrypto;

-- ───────────────────────── Профили админов ─────────────────────────
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  email text not null,
  display_name text,
  lang text not null default 'ru' check (lang in ('ru','uk','pl','en')),
  pin_hash text,
  pin_failed int not null default 0,
  pin_locked_until timestamptz,
  must_change_password boolean not null default false,
  is_owner boolean not null default false,
  created_at timestamptz not null default now()
);

-- Админ = есть строка в profiles
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;

-- Клиенту никогда не отдаём хэш PIN и счётчики: только через представление
create view public.admins with (security_invoker = false) as
  select id, email, display_name, lang, is_owner, created_at,
         (pin_hash is not null) as has_pin, must_change_password
  from public.profiles
  where public.is_admin();

-- ───────────────────────── Настройки ─────────────────────────
create table public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.settings(key, value) values
  ('approval_required', 'false'::jsonb),
  ('brand_context', to_jsonb('DBDC Studio — студия мобильных приложений и игр (Ticket Flow, SAKE Control, CatMon, OSIRIS). Тон: дружелюбно, по делу, без кликбейта.'::text)),
  ('ai_daily_limit', '80'::jsonb);

-- ───────────────────────── Группы и аккаунты ─────────────────────────
create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 60),
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  escendo_id text not null unique,
  platform text not null,
  handle text not null,
  display_name text,
  status text,
  followers int,
  group_id uuid references public.groups on delete set null,
  sort int not null default 0,
  hidden boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_synced_at timestamptz
);
create index on public.accounts(group_id);

create table public.account_snapshots (
  account_id uuid references public.accounts on delete cascade,
  day date not null,
  followers int,
  primary key (account_id, day)
);

-- ───────────────────────── Посты ─────────────────────────
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references public.profiles on delete set null,
  caption text not null default '',
  account_captions jsonb not null default '{}'::jsonb,   -- {account_uuid: caption}
  media jsonb not null default '[]'::jsonb,              -- [{kind, path, mime, size, w, h}]
  media_kind text not null default 'text' check (media_kind in ('text','video','photo','carousel')),
  target_account_ids uuid[] not null default '{}',
  target_group_ids uuid[] not null default '{}',
  options jsonb not null default '{}'::jsonb,            -- {instagram_type, first_comment}
  scheduled_at timestamptz,                              -- null = сразу
  status text not null default 'draft' check (status in
    ('draft','pending_approval','rejected','scheduled','publishing','processing','published','partly_published','failed')),
  approved_by uuid references public.profiles on delete set null,
  approved_at timestamptz,
  reject_reason text,
  escendo_post_id text unique,
  ai_review jsonb,
  external boolean not null default false,               -- пост, созданный в Escendo напрямую
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.posts(status);
create index on public.posts(scheduled_at);

create table public.post_targets (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts on delete cascade,
  account_id uuid references public.accounts on delete set null,
  escendo_target_id text,
  platform text,
  status text,
  error text,
  permalink text,
  published_at timestamptz,
  views int, likes int, comments int, shares int,
  stats_at timestamptz,
  unique (post_id, account_id)
);
create index on public.post_targets(account_id, published_at);

create table public.metric_snapshots (
  id bigserial primary key,
  target_id uuid not null references public.post_targets on delete cascade,
  taken_at timestamptz not null default now(),
  views int, likes int, comments int, shares int
);
create index on public.metric_snapshots(target_id, taken_at);

-- ───────────────────────── Алерты ─────────────────────────
create table public.alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('viral','drop','reconnect','failed','tiktok_inbox')),
  dedupe_key text unique,
  account_id uuid references public.accounts on delete cascade,
  post_id uuid references public.posts on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  read_by uuid[] not null default '{}',
  created_at timestamptz not null default now()
);
create index on public.alerts(created_at desc);

-- ───────────────────────── Журнал (только дописывается) ─────────────────────────
create table public.audit_log (
  id bigserial primary key,
  actor uuid,
  actor_email text,
  action text not null,
  entity text,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index on public.audit_log(created_at desc);

create or replace function public.audit_no_change() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
create trigger audit_log_immutable before update or delete on public.audit_log
  for each row execute function public.audit_no_change();

create or replace function public.log_action(p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_log(actor, actor_email, action, entity, entity_id, details)
  values (auth.uid(), (select email from public.profiles where id = auth.uid()), p_action, p_entity, p_entity_id, coalesce(p_details,'{}'::jsonb));
end $$;
revoke all on function public.log_action(text,text,text,jsonb) from public, anon;

-- Автоматический журнал для изменений, которые клиент делает напрямую (группы, аккаунты, черновики)
create or replace function public.audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rec jsonb; old_rec jsonb; diff jsonb := '{}'::jsonb; k text;
begin
  if auth.uid() is null then return coalesce(new, old); end if;  -- service role пишет журнал сам
  if tg_op = 'DELETE' then
    perform public.log_action(tg_table_name || '.delete', tg_table_name, old.id::text, to_jsonb(old) - 'media');
    return old;
  end if;
  rec := to_jsonb(new);
  if tg_op = 'UPDATE' then
    old_rec := to_jsonb(old);
    for k in select jsonb_object_keys(rec) loop
      if k not in ('updated_at') and rec->k is distinct from old_rec->k then
        diff := diff || jsonb_build_object(k, jsonb_build_object('from', old_rec->k, 'to', rec->k));
      end if;
    end loop;
    if diff = '{}'::jsonb then return new; end if;
    perform public.log_action(tg_table_name || '.update', tg_table_name, new.id::text, diff - 'media');
  else
    perform public.log_action(tg_table_name || '.create', tg_table_name, new.id::text, rec - 'media');
  end if;
  return new;
end $$;

create trigger groups_audit after insert or update or delete on public.groups for each row execute function public.audit_trigger();
create trigger accounts_audit after update on public.accounts for each row execute function public.audit_trigger();
create trigger posts_audit after insert or update or delete on public.posts for each row execute function public.audit_trigger();

-- ───────────────────────── Защита полей от клиента ─────────────────────────
-- Клиент может править только «безопасные» поля. Остальное — Edge Functions (service role).
create or replace function public.guard_accounts() returns trigger language plpgsql as $$
begin
  if auth.uid() is null then return new; end if;
  if new.escendo_id is distinct from old.escendo_id or new.platform is distinct from old.platform
     or new.handle is distinct from old.handle or new.status is distinct from old.status
     or new.followers is distinct from old.followers or new.hidden is distinct from old.hidden then
    raise exception 'forbidden: this change needs PIN';
  end if;
  return new;
end $$;
create trigger accounts_guard before update on public.accounts for each row execute function public.guard_accounts();

create or replace function public.guard_posts() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.status not in ('draft','pending_approval') or new.escendo_post_id is not null
       or new.approved_by is not null or new.external then
      raise exception 'forbidden: publish only through PIN';
    end if;
    new.created_by := auth.uid();
    return new;
  end if;
  -- UPDATE: только черновики/на согласовании/отклонённые, и только в эти же статусы
  if old.status not in ('draft','pending_approval','rejected') then
    raise exception 'forbidden: post already sent';
  end if;
  if new.status not in ('draft','pending_approval') or new.escendo_post_id is distinct from old.escendo_post_id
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
create trigger posts_guard before insert or update on public.posts for each row execute function public.guard_posts();

create or replace function public.guard_posts_delete() returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and old.status not in ('draft','pending_approval','rejected') then
    raise exception 'forbidden: delete sent posts through PIN';
  end if;
  return old;
end $$;
create trigger posts_guard_delete before delete on public.posts for each row execute function public.guard_posts_delete();

-- ───────────────────────── PIN ─────────────────────────
-- Первый PIN ставит сам админ (без старого PIN). Смена — через vulyk-admin.
create or replace function public.set_initial_pin(p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pin !~ '^[0-9]{4}$' then raise exception 'PIN must be 4 digits'; end if;
  update public.profiles set pin_hash = crypt(p_pin, gen_salt('bf', 10)), pin_failed = 0, pin_locked_until = null
   where id = auth.uid() and pin_hash is null;
  if not found then raise exception 'PIN already set'; end if;
  perform public.log_action('pin.set_initial', 'profiles', auth.uid()::text, '{}'::jsonb);
end $$;
revoke all on function public.set_initial_pin(text) from public, anon;
grant execute on function public.set_initial_pin(text) to authenticated;

-- Проверка PIN: 10 ошибок подряд → блокировка на 3 часа. Вызывает только service role.
create or replace function public.check_pin(p_uid uuid, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare p public.profiles;
begin
  select * into p from public.profiles where id = p_uid for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_profile'); end if;
  if p.pin_hash is null then return jsonb_build_object('ok', false, 'reason', 'no_pin'); end if;
  if p.pin_locked_until is not null and p.pin_locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'locked_until', p.pin_locked_until);
  end if;
  if p_pin ~ '^[0-9]{4}$' and crypt(p_pin, p.pin_hash) = p.pin_hash then
    update public.profiles set pin_failed = 0, pin_locked_until = null where id = p_uid;
    return jsonb_build_object('ok', true);
  end if;
  if p.pin_failed + 1 >= 10 then
    update public.profiles set pin_failed = 0, pin_locked_until = now() + interval '3 hours' where id = p_uid;
    insert into public.audit_log(actor, actor_email, action, entity, entity_id, details)
      values (p_uid, p.email, 'pin.locked', 'profiles', p_uid::text, jsonb_build_object('until', now() + interval '3 hours'));
    return jsonb_build_object('ok', false, 'reason', 'locked', 'locked_until', now() + interval '3 hours');
  end if;
  update public.profiles set pin_failed = p.pin_failed + 1 where id = p_uid;
  return jsonb_build_object('ok', false, 'reason', 'wrong', 'left', 10 - (p.pin_failed + 1));
end $$;
revoke all on function public.check_pin(uuid, text) from public, anon, authenticated;

create or replace function public.set_pin_hash(p_uid uuid, p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pin is null then
    update public.profiles set pin_hash = null, pin_failed = 0, pin_locked_until = null where id = p_uid;
  else
    if p_pin !~ '^[0-9]{4}$' then raise exception 'PIN must be 4 digits'; end if;
    update public.profiles set pin_hash = crypt(p_pin, gen_salt('bf', 10)), pin_failed = 0, pin_locked_until = null where id = p_uid;
  end if;
end $$;
revoke all on function public.set_pin_hash(uuid, text) from public, anon, authenticated;

-- Состояние PIN для своего профиля (без хэша)
create or replace function public.my_pin_state() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('has_pin', pin_hash is not null, 'locked_until',
         case when pin_locked_until > now() then pin_locked_until end, 'failed', pin_failed)
  from public.profiles where id = auth.uid();
$$;
grant execute on function public.my_pin_state() to authenticated;

-- ───────────────────────── ИИ: кэш и учёт ─────────────────────────
create table public.ai_cache (
  hash text primary key,
  kind text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create table public.ai_usage (
  id bigserial primary key,
  user_id uuid,
  kind text not null,
  model text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cached boolean not null default false,
  cost_usd numeric(10,6) not null default 0,
  created_at timestamptz not null default now()
);
create index on public.ai_usage(created_at);

-- ───────────────────────── RLS ─────────────────────────
alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.groups enable row level security;
alter table public.accounts enable row level security;
alter table public.account_snapshots enable row level security;
alter table public.posts enable row level security;
alter table public.post_targets enable row level security;
alter table public.metric_snapshots enable row level security;
alter table public.alerts enable row level security;
alter table public.audit_log enable row level security;
alter table public.ai_cache enable row level security;
alter table public.ai_usage enable row level security;

-- profiles: читаем через view admins; свой профиль можно править только в безопасных полях
create policy profiles_self_select on public.profiles for select using (id = auth.uid());
create policy profiles_self_update on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
create or replace function public.guard_profiles() returns trigger language plpgsql as $$
begin
  if auth.uid() is null then return new; end if;
  if new.pin_hash is distinct from old.pin_hash or new.pin_failed is distinct from old.pin_failed
     or new.pin_locked_until is distinct from old.pin_locked_until or new.is_owner is distinct from old.is_owner
     or new.email is distinct from old.email or new.id is distinct from old.id then
    raise exception 'forbidden';
  end if;
  -- must_change_password можно только снять (после смены пароля)
  if new.must_change_password and not old.must_change_password then raise exception 'forbidden'; end if;
  return new;
end $$;
create trigger profiles_guard before update on public.profiles for each row execute function public.guard_profiles();

create policy settings_read on public.settings for select using (public.is_admin());

create policy groups_all on public.groups for all using (public.is_admin()) with check (public.is_admin());

create policy accounts_read on public.accounts for select using (public.is_admin());
create policy accounts_update on public.accounts for update using (public.is_admin()) with check (public.is_admin());

create policy snapshots_read on public.account_snapshots for select using (public.is_admin());

create policy posts_read on public.posts for select using (public.is_admin());
create policy posts_insert on public.posts for insert with check (public.is_admin());
create policy posts_update on public.posts for update using (public.is_admin()) with check (public.is_admin());
create policy posts_delete on public.posts for delete using (public.is_admin());

create policy targets_read on public.post_targets for select using (public.is_admin());
create policy msnap_read on public.metric_snapshots for select using (public.is_admin());

create policy alerts_read on public.alerts for select using (public.is_admin());
-- отметить прочитанным — через функцию
create or replace function public.mark_alerts_read(p_ids uuid[]) returns void
language sql security definer set search_path = public as $$
  update public.alerts set read_by = array_append(read_by, auth.uid())
   where id = any(p_ids) and not (auth.uid() = any(read_by)) and public.is_admin();
$$;
grant execute on function public.mark_alerts_read(uuid[]) to authenticated;

create policy audit_read on public.audit_log for select using (public.is_admin());
create policy ai_usage_read on public.ai_usage for select using (public.is_admin());

grant select on public.admins to authenticated;

-- ───────────────────────── Хранилище медиа ─────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('vulyk-media', 'vulyk-media', false, 52428800,
        array['video/mp4','video/quicktime','video/webm','image/jpeg'])
on conflict (id) do nothing;

create policy vulyk_media_read on storage.objects for select
  using (bucket_id = 'vulyk-media' and public.is_admin());
create policy vulyk_media_insert on storage.objects for insert
  with check (bucket_id = 'vulyk-media' and public.is_admin());
create policy vulyk_media_delete on storage.objects for delete
  using (bucket_id = 'vulyk-media' and public.is_admin() and owner = auth.uid());
