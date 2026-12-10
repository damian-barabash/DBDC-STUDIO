-- VULYK: Instagram без Facebook-страницы (вход через Instagram, graph.instagram.com)
alter table public.oauth_states drop constraint if exists oauth_states_kind_check;
alter table public.oauth_states add constraint oauth_states_kind_check check (kind in ('facebook', 'instagram', 'threads'));
