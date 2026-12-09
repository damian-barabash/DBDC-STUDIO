-- TikTok через Zernio (прямая публикация), остальные площадки — Escendo.
-- accounts.escendo_id теперь хранит ID аккаунта у провайдера (provider говорит, у какого).
alter table public.accounts add column if not exists provider text not null default 'escendo'
  check (provider in ('escendo', 'zernio'));
alter table public.accounts add column if not exists avatar_url text;
alter table public.posts add column if not exists zernio_post_id text unique;
alter table public.post_targets add column if not exists ext_target_id text;

create or replace function public.guard_accounts() returns trigger language plpgsql as $$
begin
  if auth.uid() is null then return new; end if;
  if new.escendo_id is distinct from old.escendo_id or new.platform is distinct from old.platform
     or new.provider is distinct from old.provider or new.avatar_url is distinct from old.avatar_url
     or new.handle is distinct from old.handle or new.status is distinct from old.status
     or new.followers is distinct from old.followers or new.hidden is distinct from old.hidden then
    raise exception 'forbidden: this change needs PIN';
  end if;
  return new;
end $$;

create or replace function public.guard_posts() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.status not in ('draft','pending_approval') or new.escendo_post_id is not null or new.zernio_post_id is not null
       or new.approved_by is not null or new.external then
      raise exception 'forbidden: publish only through PIN';
    end if;
    new.created_by := auth.uid();
    return new;
  end if;
  if old.status not in ('draft','pending_approval','rejected') then
    raise exception 'forbidden: post already sent';
  end if;
  if new.status not in ('draft','pending_approval') or new.escendo_post_id is distinct from old.escendo_post_id
     or new.zernio_post_id is distinct from old.zernio_post_id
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
