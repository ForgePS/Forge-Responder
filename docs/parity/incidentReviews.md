# incidentReviews: fire investigations and after action reviews

## What is here

Server (`functions/lib/parity/incidentReviews/`):

- `incidentReviews.js` registers three callables:
  - `fireInvestigations` (actions dispatched by name; module `investigations`)
  - `afterActionReviews` (actions dispatched by name; module `nerisFireReports`)
  - `afterActionAiDraft` (needs the Anthropic secret; produces a draft only, which the facilitator reviews and publishes)
- `logic.js` holds the pure rules (custody hash chain, NERIS prefill, AAR prompt/schema). The other files are `shared.js`,
  `nerisSource.js` (read-only access to NERIS reports), `investigations.js`, and `afterActions.js`.

Every write runs in a transaction, writes an audit event, checks permission and plan, and is
idempotent on a client request id.

### Fire investigations

Collections (`departments/{id}/...`): `fireInvestigationCases`, `fireInvestigationEvidence`,
`fireInvestigationCustody`, `fireInvestigationPhotos`, `fireInvestigationInterviews`,
`fireInvestigationLabSubmissions`, `fireInvestigationCounters`, `fireInvestigationAuditEvents`.

- Cases (FI-YYYY-NNNN) open from a NERIS fire report and are prefilled from its fire module (cause,
  room/floor of origin). The NERIS report is never written to. Only one open case is allowed per report.
- Each case records origin/cause, hypotheses, classification and a narrative. Saves are version-checked.
  Closing requires a classification and a narrative. A referral requires an agency. Reopening requires a note.
- Evidence log (E-001) with chain of custody. The log is append-only and each entry is hash-chained to the
  one before it. Corrections are `void` entries; nothing is edited or deleted. `verifyCustody` re-checks the chain.
- Photos/diagrams (P-/D-), interviews (I-), and lab submissions (L-) with results. A correction is a new
  entry that points at the one it corrects.
- Printable case report (embeds up to 24 photos).

### After action reviews

Collections: `afterActionReviews`, `afterActionInputs`, `afterActionPublished`, `afterActionItems`,
`afterActionCounters`, `afterActionAuditEvents`.

- A facilitator starts a review (AAR-YYYY-NNN) from a NERIS report. The report's facts and unit timeline are pulled in.
- Participants answer the five prompts (with dictation) through the `mine`/`submitInput` actions, so they
  need no read rule on drafts.
- AI draft: participant answers are scrubbed (`scrubFreeText`) and labelled P1, P2... before they are sent.
  Each draft is counted against the `afterActionDrafts` feature (60/month). The draft is stored on the review,
  and the facilitator merges or replaces sections, edits, and publishes. A published review records that an AI
  draft was used.
- Publishing writes a snapshot to `afterActionPublished` (the only AAR collection viewers can read) and
  creates or updates the action items. Owners update their own items; only managers can drop them.
- Printable AAR.

## Permissions used

- `viewInvestigations`, `manageInvestigations`
- `viewAfterActionReviews`, `manageAfterActionReviews`

## Rules

- `firestore.rules`: `fireInvestigation*` is readable with view/manage investigations.
  `afterActionPublished` is readable with view/manage AARs; the other `afterAction*` collections need manage. No client writes.
- `storage.rules`: `parity/{d}/incidentReviews/investigations/...` and `.../afterActions/...`.
  Files can only be created (jpeg/png/webp/pdf, under 25 MB, `uploadedBy` metadata = caller), never updated or deleted.

## Requests for the coordinator

- Indexes: none (`docs/parity/indexes/incidentReviews.json` is empty). All queries are single-field.
- package.json: add `tests/functions/incidentReviews.test.mjs` to `test:functions` and
  `tests/rules/incidentReviews.rules.test.mjs` to `test:rules` (it uses the Storage emulator).
  `tests/unit/incidentReviews.test.mjs` is picked up by `test:unit`.

## Known limits

- AAR attachments can be read by anyone with view AAR permission before the review is published,
  because Storage rules cannot see the review's status.
- Uploaded files are never deleted, including files attached to records that were later corrected.
