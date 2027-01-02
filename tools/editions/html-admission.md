# Before a new HTML filing becomes public

This is a publication decision, separate from extraction. Installing these files
does not turn it on. The switch starts off. There is no backfill.

When active, a new single HTML file from the archive writer goes into a
separate private object bucket first. It has no public document, source object, event, or
extraction task. The writer checks the entire object against the original. An interrupted write
stays incomplete. Repeating the arrival can finish it. A storage failure fails
the check and leaves the public archive alone.

Prior filings, replacements, existing holds, withdrawals, other formats and
genuine section packages keep their existing paths. A download with the wrong
extension can still be HTML. A set of identical HTML responses is one file.
The headless writer cannot independently file a new document. The pre-existing
download and quality checks still run before admission.

## What permits a listing

1. Check current restrictions, direct origin, institution and reporting year
   against the protected archive and the reviewed directory. Never infer
   permission from a successful download. Unknown identity, restricted material,
   conflicting versions and unverified permissions stay private.
2. Prepare inert evidence from the whole single file. No scripts, subresource
   requests or selection of favorable passages. Unusable or unsafe evidence
   stays private. The retained original is distinct from the minimized reading.
3. Require two independent readings of the same evidence, including a second
   reading of negative and uncertain cases. Authenticate the exact completed bytes
   with Ed25519 using the protected release, activation, request digest and
   pinned public key. Never take a verifying key from the relay. Both readers must identify a report and
   support the claimed institution, campus where applicable, period and a
   substantive answer with citations in the evidence. Two supported negative
   findings keep that candidate out. Disagreement, incomplete work or a failed
   check cannot admit it. The worker automatically revisits unresolved cases.
   A new request envelope is not permission to repeat a charge.
4. Check current restrictions before issuing a publication ticket or
   reading the private original. Verify the bytes and check again before
   writing the immutable plain-text source. Read the public object back
   and verify its digest and content type. Recheck restrictions at commit
   before recording one document and one publication event. The document
   enters the archive as discovered, with no extraction task.
   No HTML transcription, PDF issuance or publication of reader responses.

## Waiting for the second reading or a signed result

Use the matching migration and install the relay before or alongside the gate. An older relay refuses the
new wait request. On each poll the gate checks local access, the current
archive restrictions and signed health. If an exact request remains on
file and no answer can be read, the gate can wait without transferring
the original again. This never extends the deadline or authorizes a filing.
Loss of the original during that wait may only become apparent at the
next full check. On a possible answer, read the original again, rebuild
the request and verify the signed result through the usual path.

## Where the original goes

Postgres reserves an identity, digest and exact size before upload. It keeps
metadata and decisions only. Before upload the writer binds any resolved institution ID to that same
reservation, so recovery cannot drop the ID. It creates a binary object at
`v1/<candidate UUID>/<SHA-256>.bin` in **html-admission-private**, never
in public sources. It checks the bucket is private and uses create-only
upload. Even a successful upload needs a full matching readback. A duplicate
or lost reply can be reconciled against the same object. Keep the original
through a decline, a hold, publication or rollback. No overwrites or expiry.

* A failed upload leaves a visible reservation. The writer reports a retention
  error. After ten minutes the gate can recover a missing receipt by verifying
  the exact private object. A missing or mismatched object cannot be filed.
  Only another arrival of the same bytes can complete a missing upload.
  Never fetch a different version to fill the gap.
* Watch receiving count, age, failed recoveries and write errors. The status
  count `blocked_receiving` identifies unfinished reservations where a
  restriction prevents verification. These stay private and unconfirmed.
  A later pass checks again. Until the block clears they count separately
  from stalled transfers. Recovery hashes the stream without assembling
  another copy. The byte count includes declared sizes of unfinished uploads. It measures
  neither physical occupancy nor available space. A healthy poll cannot
  promise the next upload will fit. Check provider usage and failure signals.
* Budget one private copy per version, including declined files, plus the
  normal public copy on publication. Allow for requests and transfer on
  write verification, decision, publication and retries. There is no
  lifetime file counter or disk lease. Provider limits still apply.
  [Database backups exclude object bytes](https://supabase.com/docs/guides/platform/backups).
  Check file recovery separately. Restore only matching versions and recheck
  restrictions. If the only copy is lost, keep the reservation and report
  the missing original. Neither a database receipt nor another version
  can replace the bytes. A failed read must never trigger publication.

The archive limit is 50 MiB per original. The gate also limits new filing
metadata to 4 KiB. The static reader holds inputs over 4,000,000
bytes or 100,000 encoded evidence bytes, ambiguous markup and pages needing
unsupported content. It cannot establish browser visibility from external
styles. Only when a whole file does not fit does the reader write the same
text with less table and list markup. It drops no text. Labels that span
columns are printed once. If that form is still too large, hold the file.
Never truncate to fit. Permission to retain originals is required.

An expired unanswered request goes on hold before reconsideration. A change
in the institution name or identifier blocks the version. Age never resolves
a conflicting arrival. Prose-only pages without an identifiable title can
stay private. Entries in a menu made only of links to different editions are
marked `[link to another page]` in the evidence. They prove no title or year
and do not conflict with the filing. Any other second edition still holds it,
and so does a source that prints that mark itself. Minimization is conservative
but cannot guarantee that arbitrary prose contains no names. Require an approved
public-data route and never send known restricted material.

## Release and rollback

Use the archive [writer transition](README.md) safeguards. Fence **all** writers
including manual and automatic deployments, drain uploads and reconcile
outstanding reservations before changing writers or switching on. Check
seven days of affected arrivals and outstanding holds. Install only the
reviewed migration with the current filing function present. Verify off,
private schema isolation, anonymous and authenticated denial, writer versions,
bucket controls and the current rights and notices policy. Never apply
unrelated pending migrations to reach this one.

This revision replaces the **unapplied** migration 20261231100000.
Verify the migration ledger and absence of prior gate objects first.
If an earlier version was installed anywhere, stop there. Prepare a separate
forward migration preserving its originals. Do not replay, drop or mark it
applied. Under the fence verify the optional `p_html_bytes` argument on
`record_source_arrival` before deploying the matching writers. A new writer
against the old signature can fail even with admission off.
Off preserves the prior writer behavior. Never use off as a pause.

### Separate privileges

* Before enabling, confirm authorization for retention and for the existing
  project administrator trust boundary. Use a [private bucket](https://supabase.com/docs/guides/storage/buckets/fundamentals)
  with no public delivery, signed links, anonymous or ordinary user access.
  Check inherited policies, proxies and list, read, create, update and
  delete paths with denial controls. Verify project and bucket limits allow
  50 MiB binary uploads and a maximum-size upload and readback fit the
  handler. No migration provisions a bucket or changes storage policies.
* [Service credentials bypass RLS](https://supabase.com/docs/guides/getting-started/api-keys).
  Existing administrators and service-key holders can read, replace,
  sign or delete objects. A private bucket does not isolate them. Do not
  enable if that access is unacceptable. Give no new process a service key.
  Ingestion can reserve and acknowledge an exact version but a receipt cannot
  approve it. Confirm ordinary roles including the service role lack direct
  private table access and cannot make decisions with their credentials alone.
* The decision process authenticates each exact operation with a fresh
  HMAC-SHA256 proof. Only the decision process and the private database
  verifier hold the key. Require protected provisioning, pinned HTTPS to
  the upload handler, clock agreement and replay rejection. Never put the
  key in a migration, a log, project-wide settings or a request. Disable the
  binding before rotating it. Missing authorization must stop the request.
* The existing upload handler combines that proof with its service identity.
  The database checks both. No ordinary API role may run the internal work
  function. Only the signed request can select an operation. Publishing
  requires an invocation-specific ticket for the same approved candidate,
  request and source digest. The handler verifies the private original, derives
  the destination and checks immutable storage itself. The decision process
  has no database login, general service key or signing authority over tokens.
  Protect the handler and its delivery path. The service role is shared,
  so the role alone cannot attest which function invoked a database routine.
* The exchange sees only minimized requests and responses. Use separate
  identities and a temporary local socket with peer checks on both ends.
  No database or publication access and no object listing are required on
  this side. A missing response and an unreadable response both mean wait.
  Authenticate results and current-interval health **outside** the relay.
  Bind each signature to its message type, release and activation. Pause
  and reprovision trusted pins before accepting a signing-key change.
* The read-only monitor consumes the signed health document only after
  a successful local poll. It needs neither the capability nor a signing key.
  Use one outward notification path. Failed and missing confirmations retry.

### Operating limits

Confirm both readers, approved data handling, separate funding and reservation
of the full pair before dispatch. The joint ceilings are USD 0.50 per pair
and USD 25 per UTC calendar month, including unresolved liabilities. Uncertain
spending stops work. No automatic top-up or substitute reader. Missing health,
delivery, authority or budget evidence is never a successful check.

Record the first activation in UTC. The existing watchdog is the single
outward alert sender. It checks aggregate health even at zero arrivals.
At 30 and 60 elapsed days it requests a review of reader coverage, errors,
disagreements, expenditure and pending originals. Repeat daily until each
review is separately acknowledged against its activation, release and confirmed
notification. Neither date turns off the second reader. Verify delivery,
missing telemetry and a failed notification before launch.

To stop admission, pause the private switch, stop handoff and drain in-flight
work. A pause invalidates approvals. New arrivals still require private storage. Never revert
to eager upload. Check for interrupted originals, retained objects, outstanding
reservations and any possibly visible object before resuming. Storage and SQL
are not one transaction. A fully approved upload interrupted before commit
may have created an unlisted object. A possible cleanup path is an alarm, never a deletion instruction. Stop the gate until the exact path is reconciled under
existing access and withdrawal procedures. Do not delete data or clear holds.
A previously filed report remains subject to ordinary takedown procedures.

## Offline checks

Run at the repository root with the Python test dependencies, cryptography (tested with 50.0.2) and disposable
PostgreSQL binaries on PATH. Verify no database tests were skipped.

    python -m unittest discover -s tools/editions -p 'test_html_*.py'
    python -m unittest tools.ops.test_pipeline_watchdog

Tests use invented institutions, local sockets and simulated private storage.
They cannot establish operational access, funding or live reader accuracy.
