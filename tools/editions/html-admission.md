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

An original can be up to 50 MiB. The private store stops at 1 GiB of source
bytes, excluding database overhead. There is no automatic deletion. The
static reader holds inputs over 4,000,000 bytes or 100,000 encoded evidence
bytes, ambiguous markup and pages needing unsupported content. It cannot
establish browser visibility from external styles. Never truncate to fit.
Permission to retain the original and storage headroom are prerequisites.
The 80% threshold stops processing and calls for a capacity check. The hard
limit does not include indexes, metadata, WAL or backups. Size those separately.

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
* Only the existing Edge publisher may use the dedicated database role.
  It needs execution of the gate function, not access to the private schema.
  Require isolated provisioning and renewal. A project-wide environment
  variable shared by unrelated functions is insufficient. Never place a
  token issuer or a general database credential on the decision host.
  The status check fails in the last seven days before publisher expiry.
  Renew ahead of this warning and verify the new identity before use.
* The protected decision process uses a separate, scoped capability. The
  ordinary upload handler keeps its service authorization. The gate handler
  refuses arbitrary operations. A publication request names an approved
  candidate, request and source digest. The Edge writer reconstructs the
  original, derives the destination and verifies immutable storage itself.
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
work. A pause invalidates approvals and keeps capturing privately. Never revert
to eager upload. Check for interrupted originals, retained capacity, outstanding
reservations and any possibly visible object before resuming. Storage and SQL
are not one transaction. A fully approved upload interrupted before commit
may have created an unlisted object. A possible cleanup path is an alarm, never a deletion instruction. Alarm and reconcile the exact path under
existing access and withdrawal procedures. Do not delete data or clear holds.
A previously filed report remains subject to ordinary takedown procedures.

## Offline checks

Run at the repository root with the Python test dependencies, cryptography (tested with 50.0.2) and disposable
PostgreSQL binaries on PATH. Verify no database tests were skipped.

    python -m unittest discover -s tools/editions -p 'test_html_*.py'
    python -m unittest tools.ops.test_pipeline_watchdog

Tests use invented institutions, local sockets and simulated private storage.
They cannot establish operational access, funding or live reader accuracy.
