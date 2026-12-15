# Workstream 2: `exposures` (health and exposure records)

Plan module `personnel`. Collection prefixes `exposure`, `healthRecord`. Permissions
`reportExposure`, `viewExposureRecords` and `manageExposureRecords` are already in the
scaffold. This workstream adds no new permissions or menu items.

## What was built

- **Exposure records.** Every active member sees their own exposure and health records
  in the Employee Portal (**My Exposures**), whatever their exposure permissions: it is
  their own record. Members with `reportExposure` also report their own exposures there;
  without it the page is read-only. Officers with `manageExposureRecords` record exposures for any
  member from **Health & Exposure**. Each record has:
  - the type: fire smoke, hazmat, bloodborne, airborne, carcinogen, noise, heat, PFAS from
    gear, or other
  - date, time, duration, location and activity
  - the incident: a NERIS report, or an incident number as typed
  - route of exposure
  - named chemicals with CAS numbers (the check digit is validated) and UN numbers, or a
    free-text agent
  - PPE worn and its condition afterwards, and SCBA use with a note
  - decon: gross decon on scene, skin wipes, shower within the hour, gear bagged, gear sent
    for advanced cleaning
  - linked gear item ids (`gearItemIds`)
  - symptoms and a description, with voice dictation through `DictationButton`
  - medical evaluation: status, date, provider and outcome
  - follow-up actions with due dates, assignee and status
  - supervisor review, status history and documents

  The workflow is `reported` → `reviewed` → `closed`. An officer can reopen a reviewed or
  closed record, which needs a note. An officer can void a record from any state, which
  needs a reason. Records are never deleted. A member can edit their own record and attach
  documents until it is reviewed. An officer can't review their own exposure.
- **Linking an incident.** If the user can read NERIS reports, the form lists them (from
  the `hlfd-rms-neris-fire-reports` list). Otherwise the user types the incident number.
  The server resolves the report by id or by report number, in both list storage formats,
  and copies its number, date, address and type onto the exposure so the history stands on
  its own. If the number doesn't match a report, it is kept as typed.
- **Health records.** These cover:
  - the annual medical exam (NFPA 1582)
  - fitness evaluation (NFPA 1583)
  - cancer screenings (skin, colorectal, low-dose CT, PSA, mammogram and others)
  - vaccinations (Hep B, Hep A, Tdap/Td, influenza, COVID-19, MMR, varicella and others,
    with dose number)
  - respirator medical clearance, hearing test and TB screening
  - other

  Each record holds a result (including "cleared with restrictions" and the
  restrictions), the provider, notes and documents. Officers with `manageExposureRecords`
  add, edit or void them for anyone. Members add their own from the portal (next section).
- **Members' own health records.** In **My Exposures**, a member with `reportExposure`
  adds a physical, screening, vaccination or clearance they had elsewhere (**Add my
  health record**), with the same types and fields as the officers' form, and can then
  attach the document (a vaccination card or clinic note).
  - The record is always filed under the caller's own linked personnel record. The server
    reads it from their membership (`users/{uid}.personnelId`); any `personnelId`,
    `memberUid` or status the browser sends is ignored. A sign-in with no linked personnel
    record can't add one.
  - It is saved with `source: "member"` and `status: "pending"` ("Awaiting
    verification"). Officers' records are saved with `source: "officer"` and `status:
    "active"` (records from before this change have no `source` and count as officers').
  - The member can edit, attach documents to, or withdraw (optional reason) the record
    only while it is pending. A withdrawn record is kept with `status: "withdrawn"`, never
    deleted, and is hidden from the member's history.
  - An officer with `manageExposureRecords` **verifies** it (`status: "active"`) or
    **rejects** it with a reason the member sees (`status: "rejected"`), from the record on
    the **Health records** tab. The tab has a status filter ("Awaiting verification" shows
    the queue) and the summary counts records to verify. Nobody verifies their own record
    (platform creators aside). An officer can't edit or void a pending record: verify or
    reject it first. After verification only officers change it (through the usual edit,
    with an audit event listing the changed fields); a rejected or withdrawn record can't
    be changed by anyone.
  - Settings has **Members may add their own health records** (on by default,
    `exposureSettings/main.memberHealthRecords`). When off, members can't add or edit
    their records; they can still withdraw a pending one.
- **Verification rule for due dates.** Only records on file count toward due dates and
  required records: records an officer entered, and members' records once verified
  (`status` "active", or no status on older records). A pending record shows as
  "Awaiting verification" in the member's **Due and coming up** list and on the **Due**
  tab, but it doesn't satisfy a requirement or replace the due date from the last
  verified record until an officer verifies it. Rejected, withdrawn and voided records
  never count. (`countsTowardDue` in `logic.js`, mirrored by `countsTowardDue` and
  `latestByKind` in `exposureLogic.js`.)
- **Due dates.** You can set the next due date by hand. If you leave it blank, it is
  worked out from the date:
  - vaccines and named cancer screenings use their own interval (for example, Tdap is 10
    years, influenza 1 year, cervical 3 years)
  - every other type uses the department's interval in **Settings**
    (`exposureSettings/main`)

  Settings also hold the warning window (default 30 days) and the records every member
  needs (default: physical and respirator clearance). The **Due** tab and each member's
  history list:
  - each kind of record's next due date, taken from its latest record
  - required records that aren't on file
  - open exposure follow-ups

  Each item is shown as overdue, due soon or current.
- **History export for presumptive-cancer and workers' compensation claims.** A member
  exports their own history (portal); `view`/`manage` officers export anyone's (**Member
  history** tab). Two formats are available:
  - CSV: one row per exposure or health record, with spreadsheet formulas neutralized
  - a printable page (print or save as PDF), marked confidential

  Each export fetches fresh data from `exposureMemberHistory` and writes an
  `exposure.history.exported` audit event.
- **Documents.** PDFs and photos (JPEG, PNG or WebP, under 15 MB) are stored in Storage
  at `parity/{d}/exposures/{memberUid|unlinked}/{recordId}/{file}`. The browser uploads
  the file, then `exposureAttachDocument` checks it before listing it on the record:
  - the file is in that record's folder
  - its name matches the pattern
  - it has an allowed type and size
  - the caller uploaded it (`customMetadata.uploadedBy`)

  Officers can remove a document, which needs a reason, and the file is deleted. Documents
  open through `getBlob`, so no reusable download-token URL is created.
- **Activity tab.** Shows the module's audit trail. Audit summaries name the member and
  what kind of record changed, but never medical details. Edits list only the names of the
  fields that changed.

## Confidentiality

- **Firestore** (`parityExposuresReadable`): only these can read the four collections:
  - members granted `viewExposureRecords` or `manageExposureRecords` (from their
    `memberGrants`)
  - platform creators
  - the shared demo account in the demo department

  Unlike the shared `memberCanAny`, the department-admin role bypass is **not** applied.
  An IT admin with only `reportExposure` reads nothing. Members never read these
  collections directly, not even their own records. The `exposureMemberHistory` callable
  serves their own records, matched by their sign-in uid or their linked `personnelId`,
  and refuses anyone else's. Browsers write nothing.
- **Storage** (`parity:exposures` block):
  - Reading: the member can read their own folder. Grants of `viewExposureRecords` or
    `manageExposureRecords` can read all. A department-admin role alone can't.
  - Uploading: a member can upload only to their own exposure while it is `reported`,
    or to a health record (`HR-…`) they added themselves while it is `pending`. The rule
    checks the record's `memberUid`, `status` and (for health records) `source`. Officers with
    `manageExposureRecords` can upload anywhere in the block.
  - Not allowed: replacing or deleting a file from the browser, and any upload in the
    public `forge-demo` department.

  The Personnel plan module is checked in both places.

## Collections (under `departments/{id}/`)

| Collection | What |
|---|---|
| `exposureRecords/{EXP-<requestId>}` | One exposure of one member (`memberUid`, `personnelId`, `memberName`, fields above, `incident`, `followUps[]`, `documents[]`, `review`, `statusHistory[]`, `gearItemIds[]`) |
| `healthRecordEntries/{HR-<requestId>}` | One physical, screening, vaccination or clearance (`type`, `subtype`, `date`, `result`, `nextDueDate`, `nextDueComputed`, `documents[]`, `source` officer or member, `status` active, pending, rejected, withdrawn or voided, `verification` {status, at, byUid, byName, reason}, `withdrawnAt`/`withdrawReason`) |
| `exposureSettings/main` | `intervals`, `dueSoonDays`, `requiredTypes`, `memberHealthRecords` |
| `exposureAuditEvents/{id}` | Audit trail, written in the same transaction as each change (exports are written on their own) |

New records take their id from the browser's request id and are created inside a
transaction, so a retried request replays instead of creating a duplicate. Edits can send
`expectedUpdatedAt` and are refused with `aborted` if someone else changed the record.

## Callables (`functions/lib/parity/exposures.js` → `./exposures/service.js`)

| Export | Who | What |
|---|---|---|
| `exposureSaveRecord` | `reportExposure` (own), `manageExposureRecords` (anyone) | Report or edit an exposure |
| `exposureSetStatus` | manage | Review, close (no open follow-ups), reopen (note), void (reason) |
| `exposureSaveFollowUp` | manage | Add or update a follow-up |
| `exposureAttachDocument` | report (own open exposure, own pending health record), manage | List an uploaded file on an exposure or health record |
| `exposureRemoveDocument` | manage | Remove a document (reason) and delete the file |
| `exposureSaveHealthRecord` | manage | Add or edit a health record |
| `exposureVoidHealthRecord` | manage | Void a health record on file (reason) |
| `exposureSaveMyHealthRecord` | report or manage, own only | Add (request id) or edit, while pending, the caller's own health record |
| `exposureWithdrawMyHealthRecord` | report or manage, own only | Withdraw the caller's own pending record (kept, not deleted) |
| `exposureVerifyHealthRecord` | manage, not own | Verify or reject (reason) a member's pending record |
| `exposureSaveSettings` | manage | Intervals, warning window, required records |
| `exposureMemberHistory` | any active member (own), view or manage (anyone) | One member's exposures, health records and settings; `exportFormat` records an export |

All of them check membership, the permission (none for a member's own history) and the `personnel` plan module through
`common.resolveCaller`. No AI is used in this workstream.

## Files

- Server:
  - `functions/lib/parity/exposures.js` (registration)
  - `functions/lib/parity/exposures/service.js`
  - `functions/lib/parity/exposures/logic.js` (pure rules)
- Browser:
  - `src/pages/ExposureRecordsPage.jsx`
  - `src/components/employee/MyExposures.jsx`
  - `src/components/exposures/*` (form, detail, health record modals, member history
    with export, settings, shared bits)
  - `src/lib/exposures/exposureLogic.js` (pure: lists mirroring the server, due dates,
    compliance, CSV and printable page)
  - `src/lib/exposures/exposureService.js` (callables, watchers, upload and open)
  - `src/lib/exposures/nerisIncidents.js`
  - `src/styles/exposures.css` (the page also imports `ems-inventory.css` for its
    tables and forms)
- Rules: `firestore.rules` (`parityExposuresReadable` body) and `storage.rules`
  (`parity:exposures` block).

## Tests

- `tests/unit/exposures.test.mjs` (28 tests, run by `npm run test:unit`). It covers:
  - the server's validation, CAS check digits, date math, status transitions, ownership
    and document folders
  - the client lists mirroring the server
  - due items and compliance
  - CSV escaping and formula neutralizing, and printable-page escaping
  - form round-trip and filters
- `tests/unit/exposuresMemberHealth.test.mjs` (12 tests): the verification rule for due
  dates, who may change a member-added record, verify/reject transitions, the setting,
  the officers' status filter and pending marks in the export.
- `tests/functions/exposures.test.mjs` (16 tests). **Add to `test:functions`.**
- `tests/functions/exposuresMemberHealth.test.mjs` (14 tests, in `test:functions`):
  members' own records (own personnel record only, browser ids ignored, retries,
  setting, edit/withdraw while pending, verify/reject, self-verification refused,
  documents, audit events).
- `tests/rules/exposuresMemberHealth.rules.test.mjs` (7 tests, in `test:rules`): members
  don't read member-added records directly (own or others'), nobody writes them from the
  browser, the department-admin bypass stays absent, and uploads only to the member's own
  pending record.
- `tests/rules/exposures.rules.test.mjs` (11 tests, Firestore and Storage). **Add to
  `test:rules`.** It checks that a member can't read another member's exposure, and can't
  read even their own directly.

## Indexes

None needed. Every query is a single-field equality or a single-field `orderBy`.
`docs/parity/indexes/exposures.json` is empty.

## Requests for the integrator

1. Add `tests/functions/exposures.test.mjs` to `test:functions` and
   `tests/rules/exposures.rules.test.mjs` to `test:rules` in `package.json`.
2. README module list: "Health & Exposure: exposure records (smoke, hazmat with CAS
   numbers, pathogens, noise, heat, PFAS), physicals, screenings, vaccinations and
   clearances with due dates, member history export for presumptive-cancer claims."
3. PPE workstream: exposures store `gearItemIds` (PPE item doc ids). PPE contamination
   events can store `exposureId` (`EXP-…`). Today the exposure form takes the gear ids as
   typed text. When `ppeItems` exists, the form could offer a picker of the member's
   assigned gear to users who can read it. That change belongs in
   `src/components/exposures/ExposureFormModal.jsx`.

## Limits and not done

- Nobody is notified when a member adds a record; officers see the count on the page.
  A member can't remove a document they attached by mistake (an officer can, with a
  reason), and can't resubmit a rejected record (they add a new one).
- The **Member history** tab and **Due** tab match records to people by `personnelId`.
  These don't appear there:
  - exposures of a member with no personnel record (sign-in only)
  - people marked inactive or retired in Personnel (they are skipped from Due)

  Those records still appear on the **Exposures** and **Health records** tabs.
- An incident number that matches a NERIS report copies that report's date, address and
  type onto the exposure. This happens even when the caller can't read NERIS reports.
  Members already have the incident number, so this was judged acceptable. Restrict it if
  needed.
- Retention: records are never deleted (void, reject and withdraw all keep the
  document), consistent with OSHA 29 CFR 1910.1020 (keep for the duration of employment
  plus 30 years). Member-added records live in `healthRecordEntries` with the others, so
  the same rules, export and retention apply to them. Reviewed December 2026:
  - The Creator Console export (`platformConsole.exportDepartmentData`) walks every
    collection under `departments/{id}`, so all four collections, including member-added
    records and their new fields, are exported.
  - Its `files` list only covers Storage under `departments/{id}/`, so documents at
    `parity/{id}/exposures/…` (and other parity modules' files) are not listed in the
    export. File contents are never in the export for any module.
  - `recordDeletion` handles only inspections and preplans, and there is no
    department-deletion function, so nothing deletes these records. The only deletes are
    an officer removing a document (with a reason, audited), which deletes that file.
- Running emulator tests in parallel sessions: the Storage emulator keeps blobs under
  `$TMPDIR/firebase/storage`. Two emulator suites on one machine can delete each other's
  blobs. Use a separate `TMPDIR` and ports if that happens.
