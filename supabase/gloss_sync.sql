-- Gloss Reader sync: run this once in your Supabase project's SQL editor.
--
-- Reading positions and notes are stored in one table. Nobody can read or
-- write the table directly: the app only calls the two functions below, and
-- each call only sees the rows for its owner id, which is a hash of the sync
-- code that your devices share.

create table if not exists public.gloss_sync (
  owner      text   not null check (owner ~ '^[0-9a-f]{64}$'),
  kind       text   not null check (kind in ('progress', 'note')),
  id         text   not null check (length(id) <= 200),
  data       jsonb  not null,
  updated_at bigint not null,
  primary key (owner, kind, id)
);

alter table public.gloss_sync enable row level security;
revoke all on public.gloss_sync from anon, authenticated;

-- Every record for one owner.
create or replace function public.gloss_pull(p_owner text)
returns table (kind text, id text, data jsonb, updated_at bigint)
language sql
security definer
set search_path = public
as $$
  select s.kind, s.id, s.data, s.updated_at
  from public.gloss_sync s
  where p_owner ~ '^[0-9a-f]{64}$' and s.owner = p_owner;
$$;

-- Saves records, keeping whichever copy of each changed last.
create or replace function public.gloss_push(p_owner text, p_items jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.gloss_sync as s (owner, kind, id, data, updated_at)
  select p_owner, i->>'kind', i->>'id', i->'data', (i->>'updated_at')::bigint
  from jsonb_array_elements(p_items) as i
  where p_owner ~ '^[0-9a-f]{64}$'
  on conflict (owner, kind, id) do update
    set data = excluded.data, updated_at = excluded.updated_at
    where s.updated_at < excluded.updated_at;
$$;

revoke all on function public.gloss_pull(text) from public;
revoke all on function public.gloss_push(text, jsonb) from public;
grant execute on function public.gloss_pull(text) to anon, authenticated;
grant execute on function public.gloss_push(text, jsonb) to anon, authenticated;
