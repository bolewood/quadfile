# Before a new HTML filing becomes public

This is a publication decision, separate from extraction. Installing these files
does not turn it on. The switch starts off. There is no backfill.

When active, a new single HTML file from the archive writer goes into private
database storage first. It has no public document, source object, event, or
extraction task. The writer checks the reassembled digest. An interrupted write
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
4. Recheck policy, holds, exact bytes and authorization. Only then may the
   publisher create the immutable plain-text source object. Read it back and
   verify the digest and content type before committing one document and
   publication event. The document is discovered, not queued for extraction.
   No HTML transcription, PDF issuance or publication of reader responses.

## Private capacity

The installation starts with **zero storage allowance**. An operator must
pin the filesystem and its size, set file, count and cumulative byte limits,
and reserve space for other workloads. First verify where the database,
temporary files and write-ahead log reside. Stop if a single volume reading
cannot establish their combined headroom. A database size is not a free-space
measurement.

On each scheduled pass, even with no filings, the isolated decision process
requests a measurement. The upload handler authenticates the request before
reading the project's [disk metrics](https://supabase.com/docs/guides/observability/metrics).
Only that handler can supply the reading for that request. The decision
process gets a confirmation, no metrics or project credentials. A new check
invalidates the old reading. Missing, stale, duplicate or inconsistent
evidence must stop the pass. A successful reading expires after 20 minutes.
It never increases the configured limits. Verify the actual metric labels,
cadence, cost and clock on the target before use.

Reserve the whole upload in 256 KiB chunks on arrival, before taking a
slot. The wrapper accepts the optional `p_html_chunks` argument. It requires
a valid declaration on a new gated file. Install and verify that signature
before the matching writer. Prior calls still work with the switch off.
A refusal before retention leaves no recoverable copy here. The writer must
report a failure. A stalled or corrupt upload stays private and charged.
Identical retries can supply missing chunks but cannot overwrite any chunk.

Plan four times the remaining payload plus 1 MiB per file and an additional
64 MiB above the operating reserve. This estimate includes a vacuum after
a checkpoint in disposable tests. It cannot bound repeated rollbacks or
growth elsewhere on the host. The lease compares database growth and WAL
movement against the latest measurement, reserving the larger of database growth and
the entire chunk table (including TOAST) again for vacuum across renewals. Require independent disk alarms.
Stop on expiry, restart or pressure. A full allowance raises a capacity alarm
even when all retained files were processed. Do not clear it by deleting files.

The archive limit is 50 MiB per original. The gate also limits new filing
metadata to 4 KiB. A smaller configured file allowance
may stop a transfer earlier. The static reader holds inputs over 4,000,000
bytes or 100,000 encoded evidence bytes, ambiguous markup and pages needing
unsupported content. It cannot establish browser visibility from external
styles. Never truncate to fit. Permission to retain originals is required.

An expired unanswered request goes on hold before reconsideration. A change
in the institution name or identifier blocks the version. Age never resolves
a conflicting arrival. Prose-only pages without an identifiable title can
stay private. Minimization is conservative but cannot guarantee that arbitrary
prose contains no names. Require an approved public-data route and never send
known restricted material.

## Release and rollback

Use the archive [writer transition](README.md) safeguards. Fence **all** writers
including manual and automatic deployments, drain uploads and reconcile
outstanding reservations before changing writers or switching on. Check
seven days of affected arrivals and outstanding holds. Install only the
reviewed migration with the current filing function present. Verify off,
private schema isolation, anonymous and authenticated denial, writer versions,
storage headroom and the current rights and notices policy. Never apply
unrelated pending migrations to reach this one.

### Separate privileges

* Ingestion may declare a candidate and write bounded chunks to its pending
  identifier. A general service key must not grant read or decision access.
  Check effective access with ordinary roles, inherited memberships and
  default grants. Stop if any can read pending bytes or act on decisions.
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
  request and source digest. The handler reconstructs the original, derives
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
work. A pause invalidates approvals. New arrivals remain subject to private storage limits. Never revert
to eager upload. Check for interrupted originals, retained capacity, outstanding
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
