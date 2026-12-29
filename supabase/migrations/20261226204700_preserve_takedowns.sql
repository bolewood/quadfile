-- ADR 0008. Both archive refresh and headless upsert set 'published' while
-- writing source metadata. Neither is a decision to restore a withdrawn slot.
-- Restore explicitly in a separate reviewed status update before retrying.
begin;
create function public.protect_withdrawn_filing()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  raise exception 'Withdrawn filing requires explicit restoration before acquisition';
end $$;
revoke all on function public.protect_withdrawn_filing() from public, anon, authenticated, service_role;

create trigger protect_withdrawn_filing
before update of source_url, source_sha256, extraction_status on public.cds_documents
for each row when (old.participation_status = 'withdrawn' and new.participation_status is distinct from 'withdrawn')
execute function public.protect_withdrawn_filing();
commit;
