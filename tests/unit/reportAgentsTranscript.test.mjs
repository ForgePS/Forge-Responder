// Dispatch audio: parsing Speech-to-Text v2 batch results into a stored transcript with
// word timings, the Speech request, clock times from offsets, tidying the AI's extraction,
// and audio file signatures. Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const { durationSeconds, parseBatchResult, timestampedText, clock, clockAt, MAX_WORDS } = require("./lib/parity/reportAgents/transcript.js");
const { batchRequest, speechSettings } = require("./lib/parity/reportAgents/speech.js");
const { normalizeExtraction, spokenClock } = require("./lib/parity/reportAgents/extract.js");
const { audioSignatureOk, audioPath } = require("./lib/parity/reportAgents/service.js");

const URI = "gs://bucket/parity/dept-a/reportAgents/dispatchAudio/rec1/audio.mp3";
const word = (w, s, e, c = 0.9) => ({ word: w, startOffset: { seconds: String(Math.floor(s)), nanos: Math.round((s % 1) * 1e9) }, endOffset: { seconds: String(Math.floor(e)), nanos: Math.round((e % 1) * 1e9) }, confidence: c });
const result = (text, words, end, extra = {}) => ({ alternatives: [{ transcript: text, confidence: 0.91, words }], resultEndOffset: { seconds: String(end), nanos: 0 }, languageCode: "en-us", ...extra });

describe("durations", () => {
  it("reads protobuf durations, strings and Longs", () => {
    assert.equal(durationSeconds({ seconds: "12", nanos: 500000000 }), 12.5);
    assert.equal(durationSeconds({ seconds: { low: 3, high: 0 }, nanos: 0 }), 3);
    assert.equal(durationSeconds({ nanos: 250000000 }), 0.25);
    assert.equal(durationSeconds("1.5s"), 1.5);
    assert.equal(durationSeconds(4), 4);
    assert.equal(durationSeconds(null), null);
    assert.equal(durationSeconds("abc"), null);
  });
});

describe("batch results", () => {
  const response = {
    results: {
      [URI]: {
        inlineResult: {
          transcript: {
            results: [
              result("Engine 1, respond to 412 Oak Street.", [word("Engine", 0.2, 0.6), word("1,", 0.6, 0.9), word("respond", 1, 1.4), word("to", 1.4, 1.5), word("412", 1.6, 2.1), word("Oak", 2.1, 2.4), word("Street.", 2.4, 2.9)], 3),
              result("", [], 5),
              result("Engine 1 on scene.", [word("Engine", 95, 95.4), word("1", 95.4, 95.6), word("on", 95.7, 95.8), word("scene.", 95.8, 96.3, 0.7)], 97),
            ],
          },
        },
      },
    },
  };

  it("keeps the text, one segment per result with timings, and every word", () => {
    const t = parseBatchResult(response, URI);
    assert.equal(t.ok, true);
    assert.equal(t.text, "Engine 1, respond to 412 Oak Street. Engine 1 on scene.");
    assert.equal(t.segments.length, 2);
    assert.deepEqual(t.segments[0], { start: 0.2, end: 3, text: "Engine 1, respond to 412 Oak Street.", confidence: 0.91 });
    assert.equal(t.segments[1].start, 95);
    assert.equal(t.wordCount, 11);
    assert.deepEqual(t.words[10], { w: "scene.", s: 95.8, e: 96.3, c: 0.7 });
    assert.equal(t.durationSeconds, 97);
    assert.equal(t.languageCode, "en-us");
    assert.equal(t.truncated, false);
  });

  it("finds the only file when the URI differs, and reads the older transcript field", () => {
    const older = { results: { other: { transcript: response.results[URI].inlineResult.transcript } } };
    assert.equal(parseBatchResult(older, URI).segments.length, 2);
  });

  it("reports a file error or a missing result", () => {
    const failed = parseBatchResult({ results: { [URI]: { error: { code: 3, message: "Audio can't be decoded" } } } }, URI);
    assert.equal(failed.ok, false);
    assert.match(failed.error, /decoded/);
    assert.equal(parseBatchResult({ results: {} }, URI).ok, false);
    assert.equal(parseBatchResult(null, URI).ok, false);
  });

  it("caps the words it stores", () => {
    const many = Array.from({ length: MAX_WORDS + 10 }, (_, i) => word(`w${i}`, i, i + 0.5));
    const t = parseBatchResult({ results: { [URI]: { inlineResult: { transcript: { results: [result("lots", many, MAX_WORDS + 20)] } } } } }, URI);
    assert.equal(t.words.length, MAX_WORDS);
    assert.equal(t.truncated, true);
  });

  it("writes timestamped lines for the extraction prompt", () => {
    const t = parseBatchResult(response, URI);
    assert.equal(timestampedText(t), "[0:00] Engine 1, respond to 412 Oak Street.\n[1:35] Engine 1 on scene.");
    assert.equal(timestampedText(t, 50), "[0:00] Engine 1, respond to 412 Oak Street.");
    assert.equal(clock(3725), "62:05");
  });
});

describe("clock times", () => {
  it("adds an offset to the recording's start, across midnight, with no time zone", () => {
    assert.equal(clockAt("2026-12-01T14:30", 95), "2026-12-01T14:31:35");
    assert.equal(clockAt("2026-12-31T23:59:30", 45), "2027-01-01T00:00:15");
    assert.equal(clockAt("", 95), "");
    assert.equal(clockAt("2026-12-01T14:30", null), "");
  });
  it("puts a spoken HH:MM on the recording's date", () => {
    assert.equal(spokenClock("2026-12-01T14:30", "14:36"), "2026-12-01T14:36");
    assert.equal(spokenClock("2026-12-01T14:30", "1436"), "2026-12-01T14:36");
    assert.equal(spokenClock("2026-12-01T14:30", "25:00"), "");
    assert.equal(spokenClock("", "14:36"), "");
  });
});

describe("extraction tidy-up", () => {
  it("dedupes units, clamps offsets, fixes unknown events and works out clock times", () => {
    const x = normalizeExtraction({
      summary: "s", nature: "Structure fire", callKind: "fire", address: "412 Oak St", crossStreet: "Maple",
      units: [{ unitId: "Engine 1", firstHeardSeconds: 0 }, { unitId: "engine-1", firstHeardSeconds: 9 }, { unitId: "Medic 4", firstHeardSeconds: -3 }, { unitId: "", firstHeardSeconds: 1 }],
      times: [
        { event: "on_scene", unitId: "Engine 1", offsetSeconds: 95, spokenTime: "", quote: "on scene" },
        { event: "teleported", unitId: "", offsetSeconds: 5000, spokenTime: "14:31", quote: "x" },
        { event: "dispatched", unitId: "", offsetSeconds: 0, spokenTime: "", quote: "respond" },
      ],
      events: [{ offsetSeconds: 95, description: "Arrival report" }, { offsetSeconds: 1, description: "" }],
      uncertain: ["street number"],
    }, { durationSeconds: 120, recordedAt: "2026-12-01T14:30" });
    assert.deepEqual(x.units.map((u) => u.unitId), ["Engine 1", "Medic 4"]);
    assert.equal(x.units[1].firstHeardSeconds, 0);
    assert.deepEqual(x.times.map((t) => t.event), ["dispatched", "on_scene", "other"]);
    assert.equal(x.times[1].clockTime, "2026-12-01T14:31:35");
    assert.equal(x.times[2].offsetSeconds, 125, "clamped to the recording's length");
    assert.equal(x.times[2].clockTime, "2026-12-01T14:31", "a spoken time wins over the offset");
    assert.equal(x.events.length, 1);
    assert.equal(x.callKind, "fire");
    assert.equal(normalizeExtraction({ callKind: "space" }).callKind, "unknown");
  });
});

describe("speech request and audio files", () => {
  it("asks Speech-to-Text v2 for word timings with automatic decoding and an inline result", () => {
    const req = batchRequest({ projectId: "p", location: "global", model: "long" }, { gcsUri: URI, languageCode: "en-US" });
    assert.equal(req.recognizer, "projects/p/locations/global/recognizers/_");
    assert.deepEqual(req.config.autoDecodingConfig, {});
    assert.equal(req.config.features.enableWordTimeOffsets, true);
    assert.deepEqual(req.files, [{ uri: URI }]);
    assert.deepEqual(req.recognitionOutputConfig, { inlineResponseConfig: {} });
  });
  it("reads settings from the environment, ignoring bad values", () => {
    assert.deepEqual(speechSettings({ GCLOUD_PROJECT: "proj" }), { projectId: "proj", location: "global", model: "long" });
    assert.deepEqual(speechSettings({ GCLOUD_PROJECT: "proj", DISPATCH_AUDIO_SPEECH_LOCATION: "us-central1", DISPATCH_AUDIO_SPEECH_MODEL: "chirp_2" }), { projectId: "proj", location: "us-central1", model: "chirp_2" });
    assert.equal(speechSettings({ DISPATCH_AUDIO_SPEECH_LOCATION: "../x" }).location, "global");
  });
  it("checks the file's first bytes against its type", () => {
    assert.equal(audioSignatureOk(Buffer.from("ID3\u0004\u0000"), "mp3"), true);
    assert.equal(audioSignatureOk(Buffer.from([0xff, 0xfb, 0x90, 0x00]), "mp3"), true);
    assert.equal(audioSignatureOk(Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVEfmt "), "wav"), true);
    assert.equal(audioSignatureOk(Buffer.from("\u0000\u0000\u0000 ftypM4A "), "m4a"), true);
    assert.equal(audioSignatureOk(Buffer.from("OggS"), "ogg"), true);
    assert.equal(audioSignatureOk(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), "webm"), true);
    assert.equal(audioSignatureOk(Buffer.from("fLaC"), "flac"), true);
    assert.equal(audioSignatureOk(Buffer.from("%PDF-1.7"), "mp3"), false);
    assert.equal(audioSignatureOk(Buffer.from("RIFF\u0000\u0000\u0000\u0000AVI "), "wav"), false);
    assert.equal(audioPath("d", "r", "mp3"), "parity/d/reportAgents/dispatchAudio/r/audio.mp3");
  });
});
