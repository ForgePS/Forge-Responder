# Market parity modules: status, deployment and known gaps

Built December 2026 to the plan in [PLAN.md](PLAN.md). Each workstream's own report
(what it stores, its callables, rules and limits) is next to this file.

| Module | Pages | Report |
|---|---|---|
| PPE & SCBA (NFPA 1850) | PPE & Gear, SCBA, portal My PPE | [ppe.md](ppe.md) |
| Health & exposure records | Health & Exposure, portal My Exposures | [exposures.md](exposures.md) |
| Fire investigations, after action reviews | Fire Investigations, After Action Reviews | [incidentReviews.md](incidentReviews.md) |
| Permits and plan review | Permits, Plan Review (prevention menu) | [permits.md](permits.md) |
| Controlled substances ledger (EMS E5) | Controlled Substances | [controlledSubstances.md](controlledSubstances.md) |
| Response performance, accreditation, EMS performance | Response Performance, Accreditation & ISO, EMS Performance, portal My Incident Responses | [performance.md](performance.md) |
| NERIS report agent, voice narratives, dispatch audio | Report assistant in the NERIS editor, Dispatch Audio | [reportAgents.md](reportAgents.md) |
| Board reports, document capture, incident videos | Board Reports, Document Capture, Incident Videos | [aiStudio.md](aiStudio.md) |
| Culture Check, community feedback | Culture Check, Community Feedback, `/feedback/<token>`, portal My Check-in | [engagement.md](engagement.md) |

## Verified

- `npx eslint .`, `npm run test:unit` (1,491 tests), `npm run build`, `npm run test:nav`.
- `npm run test:rules` (333 tests) and `npm run test:functions` (501 tests) on the emulators.
- Offline demo (`npm run demo:offline`): every new page opens as the demo Fire Chief with no
  console errors; Response Performance calculated through the functions emulator
  (145 incidents, 2 flags); a gear item was added through its callable and showed the right
  retirement and overdue dates.
- Not checked against live services: Claude (all AI features use a stand-in client in tests),
  Google Speech-to-Text, Twilio and Resend. Most screens were not clicked through beyond
  opening them.

## Before deploying

1. **Firestore**: deploy rules and indexes (`firebase deploy --only firestore:rules,firestore:indexes,storage`).
   New indexes are in `firestore.indexes.json` (merged from `docs/parity/indexes/` with
   `node scripts/merge-parity-indexes.mjs`).
2. **Functions**: `cd functions && npm ci` (adds `@google-cloud/speech`), then deploy. The
   `ANTHROPIC_API_KEY`, `RESEND_API_KEY` and Twilio secrets already exist; nothing new.
3. **Speech-to-Text (Dispatch Audio)**: enable `speech.googleapis.com`; grant the functions
   service account `roles/speech.client`; if batch recognition can't read the bucket, grant the
   Speech service agent `roles/storage.objectViewer`. Optional env: `DISPATCH_AUDIO_SPEECH_LOCATION`,
   `DISPATCH_AUDIO_SPEECH_MODEL`, `DISPATCH_AUDIO_SPEECH_PROJECT`.
4. **Twilio (community feedback opt-outs)**: point the number's messaging webhook at
   `communityFeedbackSmsInbound` (the number is shared with shift broadcasts). Set
   `COMMUNITY_FEEDBACK_SMS_WEBHOOK_URL` if the signed URL differs from the Cloud Run host.
5. **Plans**: the new plan modules `ppe`, `investigations` and `aiAgents` are on for departments
   with no module list; add them to plans in the Creator Console as you sell them.
6. **Roles**: built-in roles carry the new permissions (`src/data/parityPermissions.js`).
   Departments with their own role records keep their stored values; grant the new permissions
   in System Admin.

## Known gaps and decisions to review

- **PPE**: no bulk import of existing gear or scheduled due-date reminders; service providers
  are vendor records inside the department, not their own tenants; a contamination record's
  exposure id isn't checked against the exposures module yet.
- **Exposures**: members add their own health records from My Exposures; they stay
  "awaiting verification" and don't count toward due dates until an officer verifies them
  (no notification is sent; officers see a count). Records are never deleted, and no
  department-deletion path exists; the Creator Console export includes every record but
  its file list leaves out parity documents under `parity/{id}/` (OSHA 1910.1020).
- **Controlled substances**: members with a sign-in code must sign out and in to witness; the
  biennial inventory is rebuilt from the ledger, so check it against a physical count.
- **Permits**: `editInspections` also lets members process permits and review plans; no
  applicant portal, online payment or applicant email.
- **Investigations/AARs**: AAR attachments are readable by AAR viewers before publication.
- **Response performance**: NERIS times are often whole minutes, which limits precision;
  NFPA 1720 "remote" is judged on staffing only.
- **Dispatch audio**: audio is uploaded by hand (Active911 alerts carry no audio link);
  transcription status is checked while the page is open.
- **Document capture**: inspection forms, apparatus check sheets and receipts are kept as filed
  captures; only training sign-ins, hydrant tests and certification cards file into modules.
- **Culture Check**: name scrubbing is best-effort; nothing notifies members when a check-in
  opens. **Community feedback**: surveys are queued by staff (no automatic survey from NERIS or
  PCR records, which hold no usable resident contact).
- The offline demo launcher opens the browser with a Windows-only command; on macOS/Linux run
  it with `-- --no-open`.
