# Report agents: NERIS report assistant, dictation and dispatch audio

Workstream 7 of `docs/parity/PLAN.md`. Module `aiAgents`; permissions `useAiAgents`
(report assistant) and `transcribeDispatchAudio` (dispatch audio).

## What it does

**Report assistant** (NERIS editor, "Report assistant" button in the editor header). A panel
opens beside the report. The member asks questions about the open report or the NERIS rules,
or asks the assistant to fill fields in ("E1 was on scene at 14:32, put the fire out with a
handline"). Each turn the assistant either answers, asks a question, or proposes changes.

- Every proposed change is checked on the server against the NERIS value sets and field
  rules (`src/lib/reportAgents/fieldCatalog.js`) before the member sees it. A change with an
  invalid code, a field that doesn't apply to this incident, a bad date or an unknown unit is
  sent back to the model as a tool error with the closest valid codes, so only valid changes
  ever reach the member.
- Each change is shown as a card (field, what's there now, the proposed value, the reason)
  with Accept and Reject (and Accept all / Reject all when several are waiting). Nothing is
  written to the report until the member accepts. On accept the browser checks the change
  again against the report as it is at that moment, records the decision through
  `reportAgentDecide`, then applies it through the editor's normal save path.
- An accepted AI-written narrative is marked as an AI draft (`aiGenerated`, `model`,
  `generatedAt`, `reviewedAt: ""`), so the existing "I've read it" review step still applies.
- A newer proposal for the same field (or unit) replaces an older one that's still waiting.
- The conversation is per member per report (`aiAgentConversations/<reportId>__<uid>`), stored
  with every proposal, its status and the model that made it.

**Dictation.** `DictationButton` (browser speech recognition, nothing sent to Forge) under the
NERIS crew notes, narrative, "anything that slowed the response", dispatch notes, rescue notes
and casualty notes fields, the ePCR crew notes and narrative, and the assistant's message box.
`src/components/reportAgents/DictatedTextArea.jsx` wraps a NERIS text box with the button. The
dictation styles (`.dictation-control`, `.dictation-button`, `.dictation-error`) had no CSS
anywhere; they now live in `src/styles/reportAgents.css`.

**Dispatch audio** (`src/pages/DispatchAudioPage.jsx`).

1. Upload: `dispatchAudioCreateUpload` reserves a recording (type, size, name, when it starts,
   optional Active911 alert) and returns its Storage path; the browser uploads the file there;
   Storage rules only accept the file the reservation describes.
2. `dispatchAudioTranscribe` checks the file (exists, size, content type, and the first bytes
   look like the declared audio format) and starts a Google Cloud Speech-to-Text v2 batch
   recognition (`long` model, word timings and confidence, automatic punctuation).
3. `dispatchAudioCheck` (the page calls it every 15 s while a recording is transcribing) asks
   Speech-to-Text for progress. When done it stores the transcript (text, segments with start
   and end, words with timings capped at 8,000 words) and then has the AI read it.
4. The AI extraction picks out the nature of the call, the kind of call, the address and cross
   street, units, times (dispatched, en route, on scene, command, under control, patient
   contact, transporting, cleared) with the words heard, notable events and anything it isn't
   sure of. Offsets become clock times from "when the recording starts" (or a spoken clock
   time). The member can re-run it and change the start time (clock times are recomputed).
5. "Start a NERIS draft from this" opens NERIS Fire Reports, starts a draft (date, address and
   kind of incident from the recording) and opens the report assistant, whose first turn reads
   the recording and proposes fields. The member accepts or rejects each one as usual.

The transcript view has time marks that play the audio from that point. Delete removes the
audio and transcript (the uploader or a platform creator).

## Collections (all written only by Cloud Functions; `allow write: if false`)

| Collection | Read by |
|---|---|
| `aiAgentConversations` | the member it belongs to (`ownerUid`), with `useAiAgents`, module on |
| `aiAgentAuditEvents` | department admins, module on |
| `dispatchAudioRecordings` | members with `transcribeDispatchAudio`, module on |
| `dispatchAudioAuditEvents` | members with `transcribeDispatchAudio`, module on |

A conversation that doesn't exist yet can't be read (the rule needs `resource`), so the panel
re-subscribes after each call.

Storage: `parity/{departmentId}/reportAgents/dispatchAudio/{recordingId}/audio.{mp3|wav|m4a|ogg|webm|flac}`.
Create only: signed-in member of the department with `transcribeDispatchAudio`, not the public
demo department, audio content type (MPEG, WAV, MP4/M4A, OGG, WebM, FLAC), under 50 MB,
`uploadedBy` metadata equal to the uploader, and a recording document created by the same
member, still `awaiting_upload`, with the same content type and upload path. No overwrite,
no browser delete. Read: members with `transcribeDispatchAudio`.

## Callables (`functions/lib/parity/reportAgents.js`)

| Callable | Permission | Calls out | Notes |
|---|---|---|---|
| `reportAgentSend` | `useAiAgents` | AI | `{reportId, report, message, requestId, dispatchAudioId?}`; idempotent per `requestId`; one turn at a time per conversation (3-minute lock); `dispatchAudioId` also needs `transcribeDispatchAudio` |
| `reportAgentDecide` | `useAiAgents` | no | `{reportId, proposalIds, decision: accepted or rejected}` |
| `reportAgentReset` | `useAiAgents` | no | clears the conversation |
| `dispatchAudioRecentAlerts` | `transcribeDispatchAudio` | no | latest 25 synced Active911 alerts |
| `dispatchAudioCreateUpload` | `transcribeDispatchAudio` | no | reserves the recording and upload path |
| `dispatchAudioUpdate` | `transcribeDispatchAudio` | no | name, start time, Active911 alert |
| `dispatchAudioTranscribe` | `transcribeDispatchAudio` | Speech | from `awaiting_upload` or `failed` |
| `dispatchAudioCheck` | `transcribeDispatchAudio` | Speech, AI | progress; stores transcript; extraction |
| `dispatchAudioExtract` | `transcribeDispatchAudio` | AI | re-read a stored transcript |
| `dispatchAudioDelete` | `transcribeDispatchAudio` | no | uploader or platform creator |

All use `common.resolveCaller(db, request, { moduleKey: "aiAgents", anyOf: [...] })` and write
an audit event (`aiAgentAuditEvents` / `dispatchAudioAuditEvents`) in the same transaction or
batch as the change. AI calls use `common.anthropicClient`, `structuredJson` (extraction) and
`MODELS.reasoning`; every AI result records its model.

Daily limits (`common.reserveAiUse`, released when the call fails): `reportAgent` 300 turns,
`dispatchAudioTranscribe` 60 recordings, `dispatchAudioExtract` 120 readings per department.

## What is sent to the AI, and scrubbing

- **Report assistant**: the report is reduced on the server (`cleanDraft`): no crew or
  personnel list, no attachments, module keys that look like names, phones, emails, dates of
  birth or contacts are dropped. The narrative, crew notes and CAD comments are passed through
  `common.scrubFreeText`, and so is the member's message (members dictate and type free text
  that can contain patient or caller names). Earlier turns are stored already scrubbed.
- **Dispatch audio**: the transcript is passed through `common.scrubFreeText` before the AI
  reads it (radio traffic can include callers' names and phone numbers), both for the
  extraction and when the report assistant reads a recording. The stored transcript is the
  unscrubbed Speech-to-Text output, readable only by members with `transcribeDispatchAudio`.
- Scrubbing catches emails, SSNs, phone numbers, dates of birth and names after words like
  "patient" or "caller"; it can't catch every name. The panel and upload form say so.

## Speech-to-Text setup (Google Cloud)

1. Enable the **Cloud Speech-to-Text API** (`speech.googleapis.com`) in the Firebase project.
2. Grant the Cloud Functions runtime service account (2nd gen default:
   `PROJECT_NUMBER-compute@developer.gserviceaccount.com`, or whichever account the functions
   run as) the role **Cloud Speech Client** (`roles/speech.client`).
3. Batch recognition reads the audio straight from the default Storage bucket
   (`gs://<bucket>/parity/...`). If transcription fails with a permission error on the file,
   also grant the Speech service agent `service-PROJECT_NUMBER@gcp-sa-speech.iam.gserviceaccount.com`
   **Storage Object Viewer** (`roles/storage.objectViewer`) on the bucket. (Not verified
   against a live project.)
4. Region: by default the global endpoint and the `long` model. Environment variables on the
   functions change it:
   - `DISPATCH_AUDIO_SPEECH_LOCATION` (e.g. `us`, `us-central1`; a regional endpoint
     `<location>-speech.googleapis.com` is used for anything but `global`)
   - `DISPATCH_AUDIO_SPEECH_MODEL` (default `long`; `chirp_2`/`chirp_3` need a supported region)
   - `DISPATCH_AUDIO_SPEECH_PROJECT` (default: the functions' project)
5. Dependency: `@google-cloud/speech` ^8.3.0 in `functions/package.json`.

The Anthropic key is the existing secret (`deps.secrets.anthropicApiKey`).

## Local emulator without keys

With the Functions emulator, `REPORT_AGENTS_AI=sample` replaces the AI with fixed answers
(`functions/lib/parity/reportAgents/sample.js`) and `DISPATCH_AUDIO_TRANSCRIBER=sample`
replaces Speech-to-Text with a fixed transcript. Neither works outside the emulator.

## Shared field catalog

`src/lib/reportAgents/fieldCatalog.js` (ESM, used by the panel) is bundled to
`functions/lib/parity/reportAgents/generated/fieldCatalog.cjs` by
`node scripts/build-report-agents-catalog.mjs`, the same way Forge AI bundles its NERIS rules.
A unit test fails if the bundle is out of date. Re-run the script after changing the catalog or
the NERIS value sets.

## Tests

- Unit (run by `npm run test:unit`): `tests/unit/reportAgentsCatalog.test.mjs` (catalog
  coverage, bundle drift, change validation and applying, the agent loop with a scripted
  model), `tests/unit/reportAgentsTranscript.test.mjs` (Speech result parsing, word caps, time
  marks, clock times, extraction tidying, request shape, settings, audio signatures).
- Callables: `tests/functions/reportAgents.test.mjs` (26 tests).
- Rules: `tests/rules/reportAgents.rules.test.mjs` (Firestore and Storage, 10 tests).

## Requests for the integrator

- Add `tests/functions/reportAgents.test.mjs` to `test:functions` and
  `tests/rules/reportAgents.rules.test.mjs` to `test:rules` in the root `package.json`.
- Optional: an npm script `"build:report-agents-catalog": "node scripts/build-report-agents-catalog.mjs"`.
  `scripts/build-report-agents-catalog.mjs` is a new file outside this workstream's folders.
- No Firestore indexes needed (`docs/parity/indexes/reportAgents.json` is empty): recordings
  are listed with a single-field `orderBy("createdAt")`, conversations are read by id.
- `NerisFireReportsPage` doesn't receive `permissions`; the panel checks `useAuth()` and
  `useTenant().isModuleEnabled("aiAgents")` itself.

## Limits and things not done

- Active911 alerts in Forge carry no audio link, so recordings are uploaded by hand; an alert
  can be linked for context (description, address, units, time). Fetching audio from a URL
  was left out on purpose (no server-side fetching of arbitrary URLs).
- The Dispatch Audio page polls `dispatchAudioCheck` only while it is open. A recording left
  transcribing finishes the next time someone with the permission opens the page.
- Speech-to-Text inline batch results are limited in size by Google; very long recordings may
  need GCS output instead. Word timings are kept for the first 8,000 words.
- Dictation uses the browser's speech recognition (Chrome, Edge, Safari); browsers without it
  show no button.
- Not tested against live Anthropic or Google services (unreachable from the build sandbox);
  both are behind injectable clients and replaced in tests. The browser UI was built and
  type-checked by the build but not clicked through in a browser.
