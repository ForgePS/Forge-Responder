# Workstream 2: `exposures` (health and exposure records)

Plan module `personnel`. Collection prefixes `exposure`, `healthRecord`. Permissions
`reportExposure`, `viewExposureRecords` and `manageExposureRecords` are already in the
scaffold. This workstream adds no new permissions or menu items.

## What was built

- **Exposure records.** Members report their own exposures from the Employee Portal
  (**My Exposures**). Officers with `manageExposureRecords` record exposures for any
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
  restrictions), the provider, notes and documents. Only `manageExposureRecords` adds,
  edits or voids them.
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
  - Uploading: a member can upload only to their own exposure while it is `reported`.
    The rule checks the record's `memberUid` and `status`. Officers with
    `manageExposureRecords` can upload anywhere in the block.
  - Not allowed: replacing or deleting a file from the browser, and any upload in the
    public `forge-demo` department.

  The Personnel plan module is checked in both places.

## Collections (under `departments/{id}/`)

| Collection | What |
|---|---|
| `exposureRecords/{EXP-<requestId>}` | One exposure of one member (`memberUid`, `personnelId`, `memberName`, fields above, `incident`, `followUps[]`, `documents[]`, `review`, `statusHistory[]`, `gearItemIds[]`) |
| `healthRecordEntries/{HR-<requestId>}` | One physical, screening, vaccination or clearance (`type`, `subtype`, `date`, `result`, `nextDueDate`, `nextDueComputed`, `documents[]`, `status` active or voided) |
| `exposureSettings/main` | `intervals`, `dueSoonDays`, `requiredTypes` |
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
| `exposureAttachDocument` | report (own open exposure), manage | List an uploaded file on an exposure or health record |
| `exposureRemoveDocument` | manage | Remove a document (reason) and delete the file |
| `exposureSaveHealthRecord` | manage | Add or edit a health record |
| `exposureVoidHealthRecord` | manage | Void a health record (reason) |
| `exposureSaveSettings` | manage | Intervals, warning window, required records |
| `exposureMemberHistory` | report (own), view or manage (anyone) | One member's exposures, health records and settings; `exportFormat` records an export |

All of them check membership, the permission and the `personnel` plan module through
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
- `tests/functions/exposures.test.mjs` (16 tests). **Add to `test:functions`.**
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

- Members can't add their own health records, for example an outside vaccination card.
  An officer enters them, and the officer can attach the member's document.
- The **Member history** tab and **Due** tab match records to people by `personnelId`.
  These don't appear there:
  - exposures of a member with no personnel record (sign-in only)
  - people marked inactive or retired in Personnel (they are skipped from Due)

  Those records still appear on the **Exposures** and **Health records** tabs.
- An incident number that matches a NERIS report copies that report's date, address and
  type onto the exposure. This happens even when the caller can't read NERIS reports.
  Members already have the incident number, so this was judged acceptable. Restrict it if
  needed.
- Retention: records are never deleted (void only), consistent with OSHA 29 CFR
  1910.1020 (keep for the duration of employment plus 30 years). Department-level data
  export and deletion (`platformConsole`, `recordDeletion`) were not reviewed for these
  collections.
- Running emulator tests in parallel sessions: the Storage emulator keeps blobs under
  `$TMPDIR/firebase/storage`. Two emulator suites on one machine can delete each other's
  blobs. Use a separate `TMPDIR` and ports if that happens.
