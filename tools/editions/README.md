# Private edition intake

Use Python 3.11+ and jsonschema from tools/ci-requirements.txt. Keep the reviewed
v1 customer schemas and examples outside the repository. Run the local tests
from the repository root with EDITION_SPEC set to that directory.

    python -m unittest tools.editions.test_exchange

Use two separate private directories on a local filesystem with hard links.
Only one process may issue or poll a filing at a time.

    from tools.editions.exchange import Filing
    filing = Filing(archive, exchange, schemas, document_id)
    filing.issue(revision, request_bytes, original_bytes)
    status, result = filing.poll()

Issue only after the acquisition record, identity and handling review authorize
private processing. Supply exact request bytes on retries. A revised submission
links to the previous result digest. Use a higher revision for withdrawal.
Retain the archive and highest issued revision across restores. Resolve any
difference with the shared request keys before resuming.

Poll again before use. Only accepted results enter private interpretation.
Count once by filing and revision. Read available sections and their printed
periods. Keep the source digest, result digest and JSON pointers. A receipt
grants no publication rights. On a notice or withdrawal stop downstream use
immediately, apply existing suppression and cache controls, and review retention.
A pending replacement, exception or raised error also blocks consumption.
Never read the archive as a fallback.

This local exercise has no scheduler, cloud credentials or publishing hook.
Do not mount object storage as a filesystem. Commission conditional object
creation and exact-key listing with the operators before any live transfer.

For the object exchange, pass S3(client, bucket, prefix) in place of the
shared directory. Supply the operator-bound client and private parent prefix
above v1. Exact delivery checks and per-filing request and notice scans need
scoped listing. Only sources, requests and receipts are writable. Conditional
writes compare existing bytes on a precondition failure. Other storage errors
stop consumption. Reconcile the highest revision and notices after an outage.
A bare withdrawal has an explicit null delivery source hash.

The optional in-process test uses boto3 and moto with no live binding.
Run the same unittest command with EDITION_MOCK_S3=1. The synthetic target
is one poll after 15 minutes. Escalate after 30 without resubmitting.

For an identical request at the next revision, local_supersedes takes the
digest of the preceding accepted edition result. The link stays local and
the request bytes must match exactly. A changed request still needs the
agreed replacement metadata. The fixture's JSON ordering is for offline
digest comparison only. Validate real objects against their original bytes.

## Synthetic commissioning only

The operator runs a single host-side oneshot from a protected production
checkout with system Python, jsonschema and boto3. No web, database, model,
container or publication access. The client uses one operator-bound default
profile and requires QUADFILE_EXCHANGE_BUCKET and QUADFILE_EXCHANGE_ID.
Keep the verified checksum list, source.html, 1.request, 2.request and the
two customer schemas under /etc/quadfile-exchange/fixture. Expected supplier
outputs stay outside the installation. State belongs to the service account
under /var/lib/quadfile-exchange/active.

Run python3 -EsB -m tools.editions once per step. Use --submit 1 twice,
then restart without arguments to poll. Wait for supplier confirmation of
receipt ingestion before --submit 2. Repeat polling. Preserve a private
copy of active as recovery before the supplier notice. After supplier
suppression, poll to issue the withdrawal and poll again after delivery.
Only a suppressed response with a withdrawn result and verified receipt
confirms completion. Repeat after restart. Run --recover once against the
older copy after withdrawal. It replays the identical withdrawal and leaves
active untouched. --check only reads the current synthetic request.
Stop on mismatch, preserve evidence and reconcile before retrying.

## Bounded private intake

Use the existing isolated service and trial state. Keep commissioning fixtures
separate. The operator sets QUADFILE_ROSTER_SHA256 to the approved digest of
the exact private roster.json bytes. The roster maps each document UUID to
revision (integer), request_sha256 and source_sha256. Use one row per source,
at most 20 rows. Match the supplier allowlist and verify its cumulative spend
limit across restarts before submission. A roster alone does not authorize spend.

Under /etc/quadfile-exchange/trial keep the roster, both pinned schemas,
requests/<id>/<revision>.json and sources/<sha256>. Use read-only inputs.
Resolve holds and verify current eligibility first. Never enqueue archive
replays. A changed source requires an accepted predecessor, a substantive
change and a link to that result. Reconcile any gap in revision history.

Run --trial submit once, then --trial poll on the ordinary interval and before
private use. Each invocation visits the roster serially. Repeating submit
checks an existing request without uploading it again. Reconcile interruptions
before retrying. A failed row produces a nonzero exit while other rows still
check notices. Preserve the roster and state for notice checks after dispatch
closes. No publication or product database writes. Exclude protected responses
from derived outputs.
