-- Фикс: guard_profiles блокировал set_initial_pin ("forbidden").
-- Внутри security definer-функций current_user = владелец функции, а прямые запросы клиента идут от роли authenticated.
-- Защищённые поля блокируем только для прямых запросов клиента.
create or replace function public.guard_profiles() returns trigger language plpgsql as $$
begin
  if auth.uid() is null or current_user not in ('authenticated', 'anon') then return new; end if;
  if new.pin_hash is distinct from old.pin_hash or new.pin_failed is distinct from old.pin_failed
     or new.pin_locked_until is distinct from old.pin_locked_until or new.is_owner is distinct from old.is_owner
     or new.email is distinct from old.email or new.id is distinct from old.id then
    raise exception 'forbidden';
  end if;
  if new.must_change_password and not old.must_change_password then raise exception 'forbidden'; end if;
  return new;
end $$;
