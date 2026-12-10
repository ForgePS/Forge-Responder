# Workstream `engagement`: Culture Check and community feedback

Module `aiAgents`. Prefixes `culture`, `communityFeedback`.

## What was built

### Culture Check (anonymous AI stay interviews)
- **Check-ins (rounds).** A Culture Check manager creates a check-in (name, dates, every active member or chosen members), opens it, and closes it. While it's open, members can be added but not removed.
- **My Check-in (Employee Portal).** An invited member has a short conversation with an AI interviewer about six areas: leadership and trust, communication, workload and staffing, training and growth, wellness and mental health, and belonging and morale. Each area has a 1–5 rating and an open answer, followed by a final "anything else" question. The member can skip an area, stop early ("Finish now"), dictate answers, and read or delete their own answers until the check-in closes.
  - The server fixes the order of the areas and the standard questions. The AI only writes a one-sentence acknowledgement and, at most three times per interview, a follow-up question.
  - If the AI is unavailable or the daily limit is reached, the interview carries on with the standard questions.
  - If an answer suggests a crisis (a pattern match on the text, or the AI's flag), the interviewer shows crisis resources: 988, Safe Call Now, and the department's EAP or peer support. It also says that nobody is alerted.
- **Summaries.** A summary can only be written after the check-in is closed, and only from at least 5 finished interviews (the department can raise this floor, never lower it).
  - Claude scores each area from 1 to 5 and gives a summary and themes per area, plus strengths, concerns, suggested leadership actions and paraphrased comments.
  - Members' average ratings are shown for an area only when at least the floor number of members rated it.
  - Every summary is saved as an AI draft with its model. A manager marks it reviewed and can add leadership notes.
- **Trends.** A table of area scores across check-ins, with the change from one check-in to the next.

### Privacy design (Culture Check)
- `cultureInterviews` and `cultureRoundKeys` are not readable from the browser by anyone, including the chief, department admins and platform creators (rules tests cover this).
- The interview document holds no uid, name, email, unit or shift. It holds only the round id, the conversation, the ratings and day-only dates.
- Answers are scrubbed before they are stored:
  - names from the department roster (users and personnel list)
  - "Captain X"-style rank-plus-name references
  - emails, phone numbers and SSN/DOB patterns (`common.scrubFreeText`)
- While a check-in is open, an interview's document id is HMAC(round key, member uid). The round key is a random secret in `cultureRoundKeys/<roundId>`. Only the member can reach their interview, and only through the callables.
- No callable ever returns another person's interview.
- Closing a check-in:
  1. deletes unfinished interviews
  2. copies each finished one to a random id, keeping only the member's answers and ratings
  3. deletes the round key

  After that, nobody can link answers to people: not the department, not someone with database access, not the member. Members can no longer delete their answers.
- The round document shows an exact finished count only at or above the floor ("Fewer than 5 finished" otherwise).
- Member interview actions write **no audit events**, because an audit trail of who took part would identify people. Staff actions (rounds, settings, summaries) are audited in `cultureAuditEvents`, which is server-only.
- **What is sent to Claude:**
  - For an interview turn: the area, the question and the member's scrubbed answer to it. Not the whole transcript, and never the name.
  - For a summary: scrubbed answers grouped by area in shuffled order, with no ids or dates, and the averaged ratings.
  - The prompt tells Claude to quote nothing and to leave out anything identifying.
- **The output is checked before it is saved** (`logic.checkSummary`): roster names and rank-plus-name references are removed, and any sentence that repeats 8 or more consecutive words of a member's answer is dropped. The counts of what was removed are saved with the summary and shown to the chief.
- Scrubbing exception (Rule 5): interview answers are the feature itself, so they go to Claude after the name and contact scrub above rather than being withheld.

### Community feedback (post-incident surveys)
- **Sending.** A manager creates a survey for one incident. The call type comes from a fixed list (Medical call, Vehicle crash, Structure fire, …). They add the incident date, an optional internal reference (never shown publicly) and one contact by text or email, or choose "copy a link".
  - Send now, save to send later, or queue. Queueing is allowed only when a manager has switched on **automatic sending** in Settings.
  - The hourly job `communityFeedbackSendDue` sends queued surveys after the delay, between 9:00 and 20:00 department time, and only while the setting is on. Nothing is ever sent without a staff action or that setting.
  - Opt-outs are checked before every message.
  - In `forge-demo` nothing is sent (`demoGuard`). Staff get the link instead.
  - Texts end with "Reply STOP to opt out." Emails include a `?stop=1` link.
- **Tokens.**
  - 32 random bytes, base64url (43 characters).
  - Only a SHA-256 hash is stored, in `communityFeedbackTokens/<surveyId>` (server-only).
  - One token per survey. Re-sending issues a new token, and the old one stops working.
  - Tokens expire after the department's setting (default 14 days, at most 30). Cancelling a survey deletes its token.
  - The public lookup is a collection-group query on the hash.
- **Public page `/feedback/<token>`.**
  - It gets only the department's name, the incident date and the call-type label. Tests assert the exact keys returned.
  - The survey has four 1–5 questions (overall, arrival time, courtesy, explained things), a comment (phone numbers and emails scrubbed) and "you may contact me about my feedback". It accepts one response.
  - The score is the average rating on a 0–100 scale, with a band: positive / mixed / negative.
- **AI follow-up (optional, on by default; a manager can switch it off).** At most 3 polite questions. It stops right away, without calling the AI, on "no thanks", "stop", "I'm done" and similar, or on the "No thanks, I'm done" button.
- **Opt-out.**
  - "Don't contact me again" on the survey page records an opt-out keyed by a hash of the contact (`communityFeedbackOptOuts`, server-only).
  - Twilio error 21610 (the recipient replied STOP) also records one.
  - `communityFeedbackSmsInbound` is a Twilio messaging webhook with a validated signature. It records STOP-type replies as opt-outs in every department that surveyed that number.
- **Rate limits.** Public calls are limited to 40 per survey per hour (stored on the token document) and 60 per caller address per 10 minutes (in memory, per instance; addresses are hashed).
- **Staff view.**
  - Stats: sent, responses and response rate, average score, sentiment counts and top themes.
  - Filters: responses, negative, wants a reply, waiting.
  - Survey detail: ratings, comment, follow-up conversation, AI analysis and replies.
  - "Analyse new responses": AI sentiment, up to three themes and a note per response, stored with the model.
  - Period summaries: AI overview, praise, concerns, themes and suggested actions, saved as a draft with the model.
  - Replies: an AI draft that staff edit before sending. A reply is allowed only when the person asked to be contacted, is not opted out, and the survey was not sent as a link. Replies are recorded on the survey, including whether AI drafted them.
- The contact is stored apart, in `communityFeedbackContacts/<surveyId>` (server-only). Staff see it masked, e.g. `(•••) •••-0101` or `pa*@example.com`.

## Collections (under `departments/<id>/`)

| Collection | Browser read | Contents |
|---|---|---|
| `cultureRounds` | `viewCultureInsights` / `manageCultureCheck` | round, invited uids, public progress |
| `cultureSummaries` | same | AI summary draft, averaged ratings, check counts, model |
| `cultureSettings` | same | `main`: `minimumResponses` |
| `cultureInterviews` | **nobody** | conversation + ratings (no identity) |
| `cultureRoundKeys` | **nobody** | round secret + private finished count (deleted at close) |
| `cultureAuditEvents` | nobody | staff actions only |
| `communityFeedbackSurveys` | `viewCommunityFeedback` / `manageCommunityFeedback` | survey, masked contact, response, follow-up, analysis, replies |
| `communityFeedbackSettings` | same | `main` |
| `communityFeedbackSummaries` | same | period summaries |
| `communityFeedbackTokens` | nobody | token hash, expiry, rate counter |
| `communityFeedbackContacts` | nobody | phone/email |
| `communityFeedbackOptOuts` | nobody | opt-outs by contact hash |
| `communityFeedbackAuditEvents` | nobody | audit |

The `parityEngagementReadable()` rule was narrowed to the readable collections listed above. Storage: no uploads; the block has a comment only.

## Callables and functions (`functions/lib/parity/engagement.js`)

- **Culture Check, members:** `cultureMyCheckIns`, `cultureInterviewTurn` (AI), `cultureFinishInterview`, `cultureDeleteMyInterview`. Any member of a department whose plan includes `aiAgents`; invitation is checked.
- **Culture Check, managers** (`manageCultureCheck`): `cultureSaveRound`, `cultureSetRoundStatus`, `cultureSummarizeRound` (AI), `cultureReviewSummary`, `cultureSaveSettings`, `cultureListInvitees`.
- **Community feedback, staff** (`manageCommunityFeedback`): `communityFeedbackSaveSettings`, `communityFeedbackCreateSurvey`, `communityFeedbackSendSurvey`, `communityFeedbackCancelSurvey`, `communityFeedbackAnalyze` (AI), `communityFeedbackSummarize` (AI), `communityFeedbackDraftReply` (AI), `communityFeedbackSendReply`. `viewCommunityFeedback` reads through the rules.
- **Public** (`invoker: "public"`, maxInstances 10): `communityFeedbackPublicGet`, `communityFeedbackPublicSubmit`, `communityFeedbackPublicFollowUp` (AI), `communityFeedbackPublicOptOut`.
- **Scheduled:** `communityFeedbackSendDue` (every 60 minutes).
- **HTTP:** `communityFeedbackSmsInbound` (Twilio webhook).

AI calls go through `common.structuredJson` (model `claude-opus-5-5`, server-side refusal fallback) with daily allowances per feature:

| Feature | Daily allowance |
|---|---|
| `cultureInterview` | 3000 |
| `cultureSummary` | 20 |
| `communityFeedbackFollowUp` | 1000 |
| `communityFeedbackAnalysis` | 100 |
| `communityFeedbackSummary` | 50 |
| `communityFeedbackReply` | 200 |

## Permissions used
`viewCultureInsights`, `manageCultureCheck`, `viewCommunityFeedback`, `manageCommunityFeedback` (already in the scaffold). No new ones.

## Indexes needed
`docs/parity/indexes/engagement.json`: three collection-group single-field overrides, used by the public token lookup, the hourly sender and the STOP webhook:
- `communityFeedbackTokens.tokenHash`
- `communityFeedbackSurveys.status`
- `communityFeedbackContacts.contact`

No composite indexes.

## Tests
- Unit: `tests/unit/engagementLogic.test.mjs` (in `npm run test:unit`).
- Functions (emulator): `tests/functions/engagement.test.mjs`. Add it to `test:functions`.
- Rules (emulator): `tests/rules/engagement.rules.test.mjs`. Add it to `test:rules`.

## Setup notes for the integrator / operations
- **STOP replies.** To record them, point the Twilio number's messaging webhook at `communityFeedbackSmsInbound`. If the URL the function sees differs from the public URL Twilio signs, set `COMMUNITY_FEEDBACK_SMS_WEBHOOK_URL`. Without the webhook, Twilio still blocks texts to numbers that replied STOP, and we record that when a send fails with 21610.
- **Shared number.** The Twilio number is shared with shift broadcasts. The webhook only records opt-outs for community feedback and sends an empty reply.

## Limits and not done
- **No automatic survey creation from NERIS/PCR records.** Those records don't hold a resident's contact we may use, and PCR phone numbers are PHI. The manager-enabled "rule" is automatic sending of queued surveys. The survey form takes an incident reference as free text rather than a picker linked to NERIS reports or PCRs.
- **Timing inference.** The per-address rate limit is per function instance (in memory), not global; the per-survey limit is global. The round's public progress changes when someone finishes or deletes at or above the floor, so a chief watching closely could infer timing. Mitigation: exact counts are hidden below the floor, and summaries are written only after close.
- **Name scrubbing is best-effort.** It covers roster names, rank + capitalised name, emails and phone numbers. Nicknames or other identifying details may slip through; the AI instruction and the output check reduce this, but it isn't a guarantee.
- **Opt-outs are per department.** They are keyed by an unsalted hash of the normalized contact. The documents are server-only, but the hash of a phone number is guessable by brute force, so treat these documents as personal data.
- **Not sent to members.** Opening a check-in doesn't notify members; the chief tells them, and the dialog says so.
- **UI not exercised in a browser.** The pages were render-checked server-side (initial state only), not clicked through in a browser.
