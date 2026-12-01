-- Single-bulk-reader lease for the extraction worker (#574).
--
-- One row per lease name. A run takes the lease at start, renews it before
-- each document and releases it at the end; a lease whose expires_at has
-- passed can be taken over, so a crashed run blocks others for at most its
-- TTL. Only service_role can read the table or call the functions.
-- tools/extraction_worker/db_guards.py is the client.

begin;

create table if not exists public.worker_leases (
  name        text primary key check (name ~ '^[a-z][a-z0-9_]{0,62}$'),
  holder      text not null check (char_length(holder) between 1 and 200),
  acquired_at timestamptz not null default now(),
  renewed_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  constraint worker_leases_expiry_after_renewal check (expires_at > renewed_at)
);

comment on table public.worker_leases is
  'Advisory leases between worker runs (one bulk reader at a time). Written only through acquire_worker_lease and release_worker_lease.';

alter table public.worker_leases enable row level security;

revoke all on table public.worker_leases from public;
revoke all on table public.worker_leases from anon, authenticated;
grant all on table public.worker_leases to service_role;

-- Take or renew a lease. Succeeds when the lease is free, expired, or
-- already held by p_holder (a renewal keeps acquired_at). Returns whether
-- p_holder holds the lease now, and the current holder either way.
create or replace function public.acquire_worker_lease(
  p_name text,
  p_holder text,
  p_ttl_seconds integer
)
returns table (acquired boolean, holder text, expires_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  changed integer;
begin
  if p_name is null or p_holder is null or char_length(p_holder) = 0 then
    raise exception 'acquire_worker_lease: name and holder are required';
  end if;
  if p_ttl_seconds is null or p_ttl_seconds < 30 or p_ttl_seconds > 21600 then
    raise exception 'acquire_worker_lease: ttl must be between 30 and 21600 seconds';
  end if;

  insert into public.worker_leases as l (name, holder, acquired_at, renewed_at, expires_at)
  values (p_name, p_holder, now(), now(), now() + make_interval(secs => p_ttl_seconds))
  on conflict (name) do update
    set holder = excluded.holder,
        acquired_at = case when l.holder = excluded.holder then l.acquired_at else now() end,
        renewed_at = now(),
        expires_at = excluded.expires_at
    where l.holder = excluded.holder or l.expires_at <= now();
  get diagnostics changed = row_count;

  return query
    select changed = 1, l.holder, l.expires_at
    from public.worker_leases l
    where l.name = p_name;
end;
$$;

-- Release a lease held by p_holder. Returns whether a row was released.
create or replace function public.release_worker_lease(
  p_name text,
  p_holder text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  delete from public.worker_leases l
  where l.name = p_name and l.holder = p_holder;
  get diagnostics removed = row_count;
  return removed = 1;
end;
$$;

revoke all on function public.acquire_worker_lease(text, text, integer) from public;
revoke all on function public.acquire_worker_lease(text, text, integer) from anon, authenticated;
grant execute on function public.acquire_worker_lease(text, text, integer) to service_role;

revoke all on function public.release_worker_lease(text, text) from public;
revoke all on function public.release_worker_lease(text, text) from anon, authenticated;
grant execute on function public.release_worker_lease(text, text) to service_role;

commit;
