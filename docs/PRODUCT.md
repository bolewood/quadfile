# Product

What Quadfile is for, in one page. Statements cite the project's own record. Lines marked **Inferred** are a reading of that record, not something the owner has stated. Correct them here when they are wrong.

## Promise

A library of college facts you can trace to the source ([README](../README.md)). Quadfile preserves the Common Data Sets that colleges publish, turns selected answers into comparable figures, and labels federal data separately. It is free and needs no account ([voice guide](../web/VOICE.md#site-promise)).

The problem is that every school publishes its own file, in its own place, and some files disappear ([PRD 001](prd/001-collegedata-fyi-v1.md#problem)).

## Who it serves

- **Families, students and counselors** looking up and comparing schools. The release notes call 2.0 "built for curious families" ([changelog](../CHANGELOG.md)).
- **Developers, researchers, journalists and institutional research staff** using the API, MCP server, CLI and downloads. They were the first audience ([PRD 001](prd/001-collegedata-fyi-v1.md#users)); the website widened it ([PRD 002](prd/002-frontend.md#premises)).

**Inferred:** when the two groups pull apart, pages are written for families, and developers are protected by keeping existing endpoints and field IDs stable.

## What good looks like

- **Every figure leads back to its source.** Keep the original, the period and the inputs to any calculation ([ADR 0011](decisions/0011-portable-annual-editions.md)).
- **A gap is better than an unsupported number.** Loyola Chicago's 2021–22 rate is withheld because its printed totals disagree ([engineering history](quadfile-2.md#what-changed-for-readers)).
- **New filings arrive.** The discovery measure is current-year renewal, not whether a job was green ([postmortem](postmortems/2026-11-24-stale-discovery-seeds.md)).
- **It feels like a delighted reference librarian.** That is the founder's stated north star ([voice guide](../web/VOICE.md#our-north-star)).

At the December 18, 2026 milestone the reviewed histories held 11,859 rates across 669 schools ([README](../README.md#quadfile-20)). That is a dated snapshot, not a live count.

## What it is not

- Not an admissions predictor. Positioning shows where scores fall; it is "not a chance-me" ([PRD 016](prd/016-academic-positioning-card.md)).
- Not a student-data business. There are no accounts, no student profile database and no sale of personal data ([privacy page source](../web/src/app/privacy/page.tsx)).
- Not a blend of sources. CDS, IPEDS and Scorecard figures keep their own labels ([PRD 021](prd/021-ipeds-coverage-layer.md)).
- Not a grant of rights to school documents. Those belong to the schools ([data license](../DATA_LICENSE.md)).

**Inferred:** reader trust outranks coverage and speed. **Inferred:** free access without accounts is meant to last, not just a launch state.

## How it looks and sounds

[`web/DESIGN_SYSTEM.md`](../web/DESIGN_SYSTEM.md) is the canonical design system and [`web/VOICE.md`](../web/VOICE.md) governs public copy. Neither is restated here. [Architecture](ARCHITECTURE.md) explains how the system works, and [security](SECURITY.md) covers what can go wrong.
