# Comparing a held replacement

The normal archive decision always comes first. A `different_bytes` hold
keeps its original metadata, even if no copy can be kept. The private copy
answers one question. **What did the archiver receive at that check?** It
cannot authorize a replacement, a download, a public source, an extraction
or a new event.

## Operating status · December 29, 2026

**Capture is off.** The archive keeps the existing source and records the
proposed replacement’s digest and metadata. If the school changes the file
again, a later download may no longer match what triggered the hold.

The offline tests passed. Hosted isolation, retention, cleanup and capacity
remain unverified. Leave the migration unapplied and capture disabled.
Revisit capture if missing originals repeatedly prevent a review decision.
Before a pilot, complete the [activation checks](#before-any-use) and obtain
separate approval. Earlier holds never trigger a backfill.

## Scope

Only the ordinary queue processor offers files already in memory. The
default is off. Forced checks, manual URLs, archive-upload, mirrors and
headless commits have no capture hook. Their holds remain reviewable.
No old hold starts a download. A later ordinary encounter with the same
input can supply a copy under a current clearance.

* Single HTML, PDF (including scans and forms), XLS, XLSX, XLSM and DOCX
  use the same byte path. The archive's extension is a hint. A ZIP signature
  alone can label a Word file as XLSX. Compare the actual bytes.
* For HTML and PDF packages, file zero is the assembly. Files 1 through N
  are the original responses in section order. Even identical assemblies
  can hide different originals. Never discard scripts, markup, annotations,
  macros or hidden sheets in the retained copy.
* Keep the existing 50 MiB limit per downloaded original. The separate
  quarantine budget is 512 MiB per set including assembly and 1 GiB total
  including unfinished reservations. The source bucket limit does not
  become a package limit. Failure leaves the hold in place.

## Before any use

This is an additive migration and an **off** Edge path. An automatic Edge
deployment on its own needs neither the migration nor new configuration.
It changes no archive outcomes, queue protocol or submission controls.
Keep the existing archive and intake cutover gates for changes to those
contracts. No automatic migration, grants to readers or cleanup job run
on merge.

Activation is separate. Require a reviewed operating window, the matching
migration from main, unchanged public grants on archive objects and a
private schema outside every API and replication feed. Check that only
the service role can call the write RPC among API roles. Verify request
body and bind parameter logging, backups, export restrictions and disposal
with the operator. Do not activate if evidence could reach logs, a public
backup, or a retention policy that conflicts with source terms.

Prove resource headroom first with synthetic inputs. The processor sends
one 2 MiB chunk per request after a metadata check. Allow for base64
overhead and the existing in-memory download and assembly. Each isolate
transfers one set at a time and can retain up to ten sets totaling 50 MiB,
or a single larger package alone. Overflow reports capacity and leaves
metadata only. Each transfer has a 90-second deadline, including repeat
chunks. The 512 MiB ceiling is a safety limit, not a throughput guarantee. PostgreSQL
rehashes one complete file in memory, which can need several times its
size. Check maximum single-file memory separately from total package size.
Budget for database storage, WAL, backups, network, runtime and
deletion overhead beyond the logical cap. An Edge timeout, memory limit
or a lost reply can interrupt a transfer. Qualify the largest intended
packages on the actual platform before enabling. Arrange and monitor
owner-only `replacement_quarantine.sweep()` first, including when archive
traffic stops. Leave off if cleanup cannot be guaranteed.

Enable only by separate decision with `ARCHIVE_REPLACEMENT_QUARANTINE=true`
on the queue processor **and** a short-lived clearance. Neither alone
retains anything. The database owner records the decision with
`replacement_quarantine.grant_clearance` using the current document and
source artifact, exact prior and incoming addresses, ordered pairs of
requested and final section addresses (empty array for one file), explicit
rights and suppression checks, a private decision reference and a lifetime
of at most 168 hours. No host-wide grant. Use stable, credential-free
addresses. Review retention separately from public availability. Verify
school, campus, year, applicable terms, sibling and alias notices, editorial
holds and restrictions outside the database. Unknowns stay metadata only.

## Operator comparison

Use the IDs from [private triage](README.md#triage-open-holds), including
repeat IDs. The legacy `bytes_stored` field describes the public archive
writer and says nothing about quarantine. In a fresh, owner-only,
read-committed, read-only transaction check one hold with bound parameters.

```sql
select case when k.id is null then 'metadata_only'
            when k.expires_at <= clock_timestamp()
              or not replacement_quarantine.eligible(h.id, k.clearance_id) then 'unavailable'
            when k.completed_at is null then 'incomplete'
            else 'verify_before_use' end as evidence,
       k.started_at, k.completed_at, k.expires_at
from public.source_arrival_holds h
left join replacement_quarantine.capture k on k.hold_id = h.id
where h.id = $1;
```

Recheck current rights and notices first. Use a private binary client,
never a browser, public URL, shell history or printed query output.
For each expected file, fetch
`select chunk_order, sha256, content from replacement_quarantine.read_capture($1,$2) order by chunk_order`
with hold ID and zero-based file number. Require continuous chunk positions,
rehash in order against the hold's incoming digest and every ordered part
digest. Verify **all** files before comparison. Stop on any missing row,
mismatch, revocation, expiry or changed incumbent. Keep inputs inert in an
authorized offline environment with no active content, external resources
or macros. Compare against the pinned incumbent artifact and its originals,
including excluded markup and qualifications. Dispose of work copies
promptly. This comparison never substitutes for fresh release checks.

The write path reserves capacity on the first chunk. A duplicate resumes
by matching already stored chunks. Unfinished reservations expire within
one hour. A completed capture never outlives its clearance. Private logs
use `quarantine_capacity` for size or quota and `quarantine_write_unconfirmed`
for uncertain writes. Neither indicates success. Check the inventory
before drawing conclusions. No capture failure retries a source.

## Restrictions, cleanup and rollback

For a new notice or uncertain rights, revoke **all** applicable clearances
immediately with `replacement_quarantine.revoke_clearance`, include related
filings and parts, run the sweep and verify removal including work copies.
Apply [existing takedown controls](../../docs/decisions/0008-takedown-process.md)
independently. The database checks current filing restrictions on access.
It cannot discover an external notice or recall an exported copy.
A restoration requires its own decision.

For rollback disable capture and revoke clearances, drain outstanding
writes, sweep and verify. Keep the private schema locked down and preserve
holds and approved sources. Expiry blocks new reads. Physical deletion,
including WAL and backups, follows the separately verified retention plan.
