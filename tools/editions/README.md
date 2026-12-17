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
