/**
 * Turn a Google Cloud Speech-to-Text v2 batch recognition result into the transcript
 * FORGE stores: full text, one segment per recognized result with its start and end in
 * seconds, and every word with its timing and confidence. Pure: no network, no Firestore.
 */

const MAX_WORDS = 8000;
const MAX_TEXT = 60000;

/** google.protobuf.Duration ({ seconds, nanos }, seconds may be a string or Long) or "1.5s" → seconds. */
function durationSeconds(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const n = Number(value.replace(/s$/, ""));
    return Number.isFinite(n) ? n : null;
  }
  if (typeof value === "object") {
    let seconds = value.seconds;
    if (seconds && typeof seconds === "object") {
      // Long: { low, high }
      seconds = typeof seconds.toNumber === "function" ? seconds.toNumber() : Number(seconds.low || 0) + Number(seconds.high || 0) * 2 ** 32;
    }
    const s = Number(seconds || 0);
    const n = Number(value.nanos || 0) / 1e9;
    const total = s + n;
    return Number.isFinite(total) ? total : null;
  }
  return null;
}

const round = (n) => (n === null || n === undefined ? null : Math.round(n * 100) / 100);

/** The file result for `uri` (or the only one) from a BatchRecognizeResponse. */
function fileResult(response, uri) {
  const results = response?.results || {};
  if (uri && results[uri]) return results[uri];
  const values = Object.values(results);
  return values.length ? values[0] : null;
}

/**
 * @param {object} response BatchRecognizeResponse (the finished operation's result)
 * @param {string} [uri] the gs:// URI that was sent
 * @returns {{ ok: boolean, error?: string, text: string, languageCode: string, durationSeconds: number|null,
 *   segments: Array<{start:number|null,end:number|null,text:string,confidence:number|null}>,
 *   words: Array<{w:string,s:number|null,e:number|null,c:number|null}>, wordCount: number, truncated: boolean }}
 */
function parseBatchResult(response, uri) {
  const empty = { text: "", languageCode: "", durationSeconds: null, segments: [], words: [], wordCount: 0, truncated: false };
  const file = fileResult(response, uri);
  if (!file) return { ok: false, error: "The transcription service returned no result for this recording.", ...empty };
  if (file.error && (file.error.code || file.error.message)) {
    return { ok: false, error: String(file.error.message || "The recording couldn't be transcribed.").slice(0, 300), ...empty };
  }
  const transcript = file.inlineResult?.transcript || file.transcript || {};
  const results = Array.isArray(transcript.results) ? transcript.results : [];
  const segments = [];
  const words = [];
  let truncated = false;
  let languageCode = "";
  let previousEnd = 0;
  for (const result of results) {
    const alt = Array.isArray(result?.alternatives) ? result.alternatives[0] : null;
    const text = String(alt?.transcript || "").trim();
    if (!text) continue;
    if (!languageCode && result.languageCode) languageCode = String(result.languageCode);
    const altWords = Array.isArray(alt.words) ? alt.words : [];
    const parsedWords = altWords.map((w) => ({
      w: String(w.word || "").slice(0, 60),
      s: round(durationSeconds(w.startOffset ?? w.startTime)),
      e: round(durationSeconds(w.endOffset ?? w.endTime)),
      c: typeof w.confidence === "number" ? round(w.confidence) : null,
    })).filter((w) => w.w);
    const end = round(durationSeconds(result.resultEndOffset ?? result.resultEndTime));
    const start = parsedWords.length && parsedWords[0].s !== null ? parsedWords[0].s : round(previousEnd);
    segments.push({
      start,
      end: end ?? (parsedWords.length ? parsedWords[parsedWords.length - 1].e : null),
      text: text.slice(0, 4000),
      confidence: typeof alt.confidence === "number" ? round(alt.confidence) : null,
    });
    if (end !== null) previousEnd = end;
    for (const w of parsedWords) {
      if (words.length >= MAX_WORDS) { truncated = true; break; }
      words.push(w);
    }
  }
  let text = segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
  if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); truncated = true; }
  const metaDuration = durationSeconds(file.metadata?.totalBilledDuration ?? transcript.metadata?.totalBilledDuration);
  const lastEnd = segments.length ? segments[segments.length - 1].end : null;
  return {
    ok: true,
    text,
    languageCode,
    durationSeconds: round(lastEnd ?? metaDuration),
    segments,
    words,
    wordCount: words.length,
    truncated,
  };
}

/** "m:ss" for an offset in seconds. */
function clock(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "?:??";
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The transcript as timestamped lines, for the extraction prompt: "[0:12] Engine 1 respond to ...". */
function timestampedText(transcript, max = 12000) {
  const lines = (transcript?.segments || []).map((s) => `[${clock(s.start)}] ${s.text}`);
  let out = "";
  for (const line of lines) {
    if (out.length + line.length + 1 > max) break;
    out += `${line}\n`;
  }
  return out.trim();
}

/**
 * The local clock time ("YYYY-MM-DDTHH:mm:ss") an offset into the recording falls on, given
 * when the recording started ("YYYY-MM-DDTHH:mm" or with seconds, local). "" when unknown.
 */
function clockAt(recordedAt, offsetSeconds) {
  const match = String(recordedAt || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match || offsetSeconds === null || offsetSeconds === undefined || !Number.isFinite(Number(offsetSeconds))) return "";
  const [, y, mo, d, h, mi, s] = match;
  // Arithmetic in UTC on the local wall-clock value, so no time zone is involved.
  const base = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s || 0));
  const t = new Date(base + Math.round(Number(offsetSeconds)) * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}

module.exports = { MAX_WORDS, durationSeconds, parseBatchResult, timestampedText, clock, clockAt };
