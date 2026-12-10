# aiStudio: monthly board reports, document capture, incident summary videos

Module `aiAgents`. Permissions used: `viewBoardReports`, `manageBoardReports`, `useAiAgents`,
plus `editCertifications` / `editPersonnel` (to file a certification card) and
`managePermissions` (to discard someone else's capture). No new permissions, menu items or
indexes are needed.

## What was built

### Monthly board reports (`src/pages/BoardReportsPage.jsx`)
- Pick a month. The server works out the department's figures for that month, the month
  before and the same month last year, in the department's time zone
  (`departments/<id>/profile/main.timezone`):
  - incidents by type, fire and medical counts, time-of-day blocks, a 13-month trend
    (NERIS reports in the `hlfd-rms-neris-fire-reports` list, voided ones left out);
  - median and 90th-percentile response (dispatch to first arrival);
  - patient care reports opened and posted (`pcrs.createdAt`; totals only);
  - training sessions, person-hours, instructional hours and unique attendees from approved
    or locked `trainingRecords` (drafts are counted separately as "awaiting approval");
  - inspections completed, passed/failed, re-inspections, violations found and corrected
    (`inspections.completedAt`, `violations.createdAt` / `closedAt`);
  - apparatus out-of-service days per unit from `fleetDowntimeEvents`, clipped to the month;
  - hydrant inspections, flow tests, hydrants serviced and repairs needed;
  - notable incidents (fires, casualties, loss, big responses) with the block, not the
    house number.
  Each figure has month-over-month and year-over-year change. Sources with no records in
  any of the three months are listed so the report says "not recorded" instead of "zero".
  All of this is pure code in `functions/lib/parity/aiStudio/boardMetrics.js` (unit tested).
- "Write AI draft": Claude writes the chief's report (title, executive summary, eight
  sections in a fixed order, highlights, concerns) from those figures only. The draft
  records the model, who asked and when.
- Edit every part; refresh the figures (keeps the text); version history with every save
  (AI draft, edit, figures refresh), view any version and copy it back into the editor;
  saves and publishing check the version you opened (someone else's newer save is never
  overwritten).
- In-page charts (inline SVG, no new dependency): grouped bars for this month / last month
  / same month last year per area, incident types, a 13-month incident trend. Fixed series
  colors in light and dark mode, legends, hover values, and the comparison table under each
  chart.
- Print / PDF: the browser's print dialog prints only the report document.
- Publish: copies the version to `boardReportPublished`, which is what members with only
  `viewBoardReports` can see. Re-drafting a published month starts a new draft; the
  published copy stays until the next publish.

### Document capture (`src/pages/DocumentCapturePage.jsx`)
- Upload a photo (JPG/PNG/WebP, shrunk in the browser to 2000 px / 5 MB) or a PDF (up to
  20 MB), optionally saying what kind it is. The file goes to Storage at
  `parity/<dept>/aiStudio/captures/<captureId>/source.<ext>`, only into the slot the
  `aiStudioCaptureCreate` callable opened for that person.
- "Read": Claude classifies it (unless the kind was chosen) and copies it into a strict JSON
  schema for its kind. The server cleans the answer (dates to YYYY-MM-DD, times to 24-hour,
  numbers, lists capped) and stores both the AI's reading and the reviewer's corrections.
- Review screen: the document (zoomable image or PDF) beside the fields; warnings from the
  AI; "read again as another kind"; attendee-to-roster matching for sign-in sheets; roster
  picker for certification cards; what's still missing before it can be filed.
- "File it" — where each kind goes:

  | Kind | Filed as | How |
  |---|---|---|
  | Training sign-in sheet | Draft **training record** (`trainingRecords/TR-<captureId>`) | Browser, through the Training module's own `saveRecordDraft` (matched members as participants, present if signed; unmatched names as external attendees; instructors matched). Goes through the Training module's normal approval. The server then checks the record exists and was created by the same person before marking the capture filed. |
  | Hydrant test / inspection form | **Hydrant flow test or inspection** | Browser, through the Hydrant module's activity import (`normalizeActivityRow` + `importHydrantActivityToTenant`), which also updates the hydrant's status. Server checks the record exists. |
  | Certification card | Item in the **Certifications** list (`hlfd-rms-certifications`) | Server, with `listStore.replaceListItems`, same shape as the Certifications page; needs `editCertifications` or `editPersonnel` and the Certifications module. Id `CERT-<captureId>`, so filing twice adds it once. |
  | Inspection form, apparatus check sheet, receipt, other | **Filed capture** (kept in `docCaptureRecords` with the file, fields and who filed it) | No writer exists that can safely take these (inspections need an occupancy and inspection workflow; apparatus checks and receipts have no matching module record). |

- Discard (uploader, administrator or creator): clears the fields and deletes the file.
  Filed captures can't be discarded.

### Incident summary videos (`src/pages/IncidentVideosPage.jsx`)
- Pick a NERIS report (search by number, type, street or date). Claude writes a five-scene
  script (dispatch, arrival, actions, outcome, lessons) with narration, an on-screen caption
  and up to four key facts per scene, and lists facts the report doesn't have.
- The server stores the script, the facts that were sent, the model, and a scene plan: unit
  times as seconds from first dispatch, the report's coordinates (rounded to ~1 m) for the
  map, a facts panel, and where each scene points on the incident timeline.
- The page plays it on a 1280x720 canvas: street map of the area (Esri World Street Map
  tiles, already used by the app's maps; there is no static-map proxy) with a slow push-in
  and a pin, or a locator card when the report has no coordinates or tiles don't load; a
  unit timeline with en-route and on-scene bars and a playhead; scene title and key facts;
  captions; the browser's speech synthesis reads the narration.
- Edit any scene (title, narration, caption, key facts); durations are re-timed to fit the
  narration. "Save and mark reviewed" records who reviewed it.
- "Record video" plays it once and records the canvas to WebM with `MediaRecorder` +
  `canvas.captureStream()` for download. Browsers can't record speech-synthesis audio
  directly; "Include narration audio" asks the person to share the tab with audio
  (`getDisplayMedia`, Chrome/Edge) and mixes that track in. Otherwise the file has captions
  and no sound. No third-party video service; video files are never uploaded.

## What is sent to Claude

- **Board reports**: department totals, comparisons, incident type counts and the
  notable-incident list (type, date, block of the street, unit count, response minutes,
  casualty counts, estimated loss). No names, no exact addresses, no patient information,
  no free text from reports.
- **Document capture**: the uploaded document itself, unscrubbed. The feature is about that
  content (names on sign-in sheets and cards are what gets filed) and it is covered by the
  `aiAgents` module in the department's plan. The file name is also sent.
- **Incident videos**: the NERIS narrative-facts allowlist (`nerisNarrative.buildNarrativeFacts`)
  minus staffing and casualty notes, with the address reduced to its block, EMS reduced to
  patient count and whether someone was transported, and the narrative passed through
  `scrubFreeText` (names after role words, phones, emails, SSNs, dates of birth). The
  coordinates are never sent. The prompt forbids names and patient details, and the
  script's text is scrubbed again on save. What was sent is stored on the video and shown
  under "What the AI was given".

All three use `common.structuredJson` (JSON-schema output, server-side fallback),
`reserveAiUse` / `releaseAiUse` (daily allowance per department: board 30, capture 200,
video 60; released when the call fails) and `aiError`. AI is refused in the `forge-demo`
department (except for creators). Every AI result is a draft: nothing is published, filed
or marked reviewed without a person's action, and the model is stored on each.

## Collections (`departments/<id>/…`; all written only by Cloud Functions)

| Collection | Contents | Read by (firestore.rules `parityAiStudioReadable`) |
|---|---|---|
| `boardReportDrafts` | Working copy per month (`BR-YYYY-MM`): text, figures, version, AI model, publish state | `manageBoardReports` |
| `boardReportVersions` | Every saved version (`BR-YYYY-MM-v<n>`), kind ai-draft / edit / metrics, published flag | `manageBoardReports` |
| `boardReportPublished` | The published version per month | `viewBoardReports` or `manageBoardReports` |
| `boardReportAuditEvents` | draft / edit / refresh / publish | `manageBoardReports` |
| `docCaptureRecords` | Capture (`DC-<requestId>`): file info, status, AI fields, reviewed fields, warnings, model, filed target | `useAiAgents` |
| `docCaptureAuditEvents` | upload / extract / file / discard | `useAiAgents` |
| `incidentVideoScripts` | Video (`IV-<requestId>`): script, scene plan, facts sent, model, review | `useAiAgents` |
| `incidentVideoAuditEvents` | script / edit / review | `useAiAgents` |

All reads also need the `aiAgents` module in the plan. Storage: `parity/<dept>/aiStudio/captures/<captureId>/source.<ext>` (storage.rules `parity:aiStudio` block): read with `useAiAgents`; create once by the person who opened the capture, matching type, under 5 MB (images) / 20 MB (PDF), with `uploadedBy` metadata, while the capture is `awaiting_upload`; never updated or deleted from the browser; not in `forge-demo`.

## Callables (`functions/lib/parity/aiStudio.js`, handlers in `aiStudio/service.js`)

| Callable | Permission | Notes |
|---|---|---|
| `aiStudioBoardMetrics` | view or manage board reports | figures only, no AI |
| `aiStudioBoardDraft` | manage | AI; idempotent on requestId |
| `aiStudioBoardRefreshMetrics` | manage | |
| `aiStudioBoardSave` | manage | baseVersion check |
| `aiStudioBoardPublish` | manage | baseVersion check; needs summary + a section |
| `aiStudioCaptureCreate` | useAiAgents | opens the upload slot |
| `aiStudioCaptureExtract` | useAiAgents | AI (classify + extract); claims the capture so double clicks don't bill twice |
| `aiStudioCaptureSave` | useAiAgents | |
| `aiStudioCaptureFile` | useAiAgents (+ cert editors for cards) | |
| `aiStudioCaptureDiscard` | uploader, managePermissions or creator | deletes the file |
| `aiStudioVideoReports` | useAiAgents | report picker (no narrative or people) |
| `aiStudioVideoScript` | useAiAgents | AI; idempotent on requestId |
| `aiStudioVideoSave` | useAiAgents | `approve: true` marks reviewed |

AI callables: `secrets: [anthropicApiKey]`, 1 GiB, 540 s timeout.

## Indexes

None. Queries are single-field (`orderBy("month")`, `orderBy("createdAt")`,
`where("reportId", "==", …)` sorted in the browser, and date-range queries on single fields
in the source collections). `docs/parity/indexes/aiStudio.json` is empty.

## Tests

- Unit (run by `npm run test:unit`): `tests/unit/aiStudioBoardMetrics.test.mjs`,
  `tests/unit/aiStudioCapture.test.mjs`, `tests/unit/aiStudioVideo.test.mjs`,
  `tests/unit/aiStudioBrowser.test.mjs`.
- Add to `test:functions`: `tests/functions/aiStudio.test.mjs` (13 tests).
- Add to `test:rules`: `tests/rules/aiStudio.rules.test.mjs` (11 tests, Firestore + Storage).

## Limits and things left undone

- The JSON schemas and prompts are tested only against a stand-in client; they have not
  been run against the live API from here.
- Recording runs in real time; the tab must stay in front (browsers slow down animation in
  background tabs). Narration audio in the file needs tab-audio sharing (Chrome/Edge);
  Firefox and Safari record captions only. Safari may not record WebM at all (the page says
  so and hides the button).
- Map tiles come from Esri's public tile service; if it can't be reached the video uses the
  locator card. Attribution ("Map: Esri") is drawn on the frame.
- Inspection forms, apparatus check sheets and receipts are kept as filed captures; nothing
  is written to the inspections, fleet or purchasing data.
- Training and hydrant filing is written by the browser through those modules' existing
  writers (they are browser services), then confirmed by the server; if the browser fails
  between the two steps, filing again is safe (same record id).
- Captures are readable by every `useAiAgents` member of the department (needed for the
  shared review list); there is no per-uploader privacy.
- Board figures read whole months with range queries; very large departments may want the
  NERIS list read cached later.
