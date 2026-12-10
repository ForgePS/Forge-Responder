/**
 * Google Cloud Speech-to-Text v2 batch recognition, behind a small interface so the
 * callables can be tested with a stand-in:
 *
 *   start({ gcsUri, languageCode }) -> { operationName, model, location }
 *   check(operationName)            -> { done: false, progress } | { done: true, error } | { done: true, response }
 *
 * Runs as the functions' service account (Application Default Credentials). The audio is
 * read by Speech-to-Text straight from Cloud Storage (gs://); nothing is downloaded here.
 *
 * Settings (environment variables, optional):
 *   DISPATCH_AUDIO_SPEECH_LOCATION  default "global" (or "us", "eu", a region)
 *   DISPATCH_AUDIO_SPEECH_MODEL     default "long"
 *   DISPATCH_AUDIO_SPEECH_PROJECT   default the functions' project
 */

const DEFAULT_LOCATION = "global";
const DEFAULT_MODEL = "long";

function speechSettings(env = process.env) {
  const projectId = env.DISPATCH_AUDIO_SPEECH_PROJECT || env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || "";
  const location = /^[a-z0-9-]{2,40}$/.test(env.DISPATCH_AUDIO_SPEECH_LOCATION || "") ? env.DISPATCH_AUDIO_SPEECH_LOCATION : DEFAULT_LOCATION;
  const model = /^[a-z0-9_-]{2,40}$/.test(env.DISPATCH_AUDIO_SPEECH_MODEL || "") ? env.DISPATCH_AUDIO_SPEECH_MODEL : DEFAULT_MODEL;
  return { projectId, location, model };
}

/** The request body for BatchRecognize (exported for tests). */
function batchRequest({ projectId, location, model }, { gcsUri, languageCode = "en-US" }) {
  return {
    recognizer: `projects/${projectId}/locations/${location}/recognizers/_`,
    config: {
      autoDecodingConfig: {},
      model,
      languageCodes: [languageCode],
      features: {
        enableWordTimeOffsets: true,
        enableWordConfidence: true,
        enableAutomaticPunctuation: true,
        profanityFilter: false,
      },
    },
    files: [{ uri: gcsUri }],
    recognitionOutputConfig: { inlineResponseConfig: {} },
  };
}

let cached = null;

/** The real adapter (one client per instance). */
function speechAdapter(env = process.env) {
  if (cached) return cached;
  const settings = speechSettings(env);
  let client = null;
  const getClient = () => {
    if (!client) {
      const { v2 } = require("@google-cloud/speech");
      client = new v2.SpeechClient(settings.location === "global" ? {} : { apiEndpoint: `${settings.location}-speech.googleapis.com` });
    }
    return client;
  };
  cached = {
    settings,
    async start({ gcsUri, languageCode }) {
      if (!settings.projectId) throw new Error("Speech-to-Text project isn't known (GCLOUD_PROJECT is not set).");
      const [operation] = await getClient().batchRecognize(batchRequest(settings, { gcsUri, languageCode }));
      return { operationName: operation.name, model: settings.model, location: settings.location };
    },
    async check(operationName) {
      const operation = await getClient().checkBatchRecognizeProgress(operationName);
      if (!operation.done) return { done: false, progress: Number(operation.metadata?.progressPercent) || 0 };
      if (operation.error) return { done: true, error: String(operation.error.message || "Transcription failed.") };
      return { done: true, response: operation.result };
    },
  };
  return cached;
}

/**
 * Local emulator only (DISPATCH_AUDIO_TRANSCRIBER=sample): a fixed transcript, so the page
 * can be tried without Google Cloud. The uploaded audio is not read.
 */
const sampleSpeech = {
  settings: { projectId: "sample", location: "sample", model: "sample" },
  async start() {
    return { operationName: `sample-${Date.now()}`, model: "sample", location: "sample" };
  },
  async check() {
    const seg = (start, end, text) => ({
      alternatives: [{
        transcript: text,
        confidence: 0.92,
        words: text.split(/\s+/).map((word, i, all) => {
          const step = (end - start) / all.length;
          return { word, startOffset: { seconds: Math.floor(start + i * step), nanos: 0 }, endOffset: { seconds: Math.floor(start + (i + 1) * step), nanos: 0 }, confidence: 0.9 };
        }),
      }],
      resultEndOffset: { seconds: end, nanos: 0 },
      languageCode: "en-us",
    });
    return {
      done: true,
      response: {
        results: {
          sample: {
            inlineResult: {
              transcript: {
                results: [
                  seg(0, 9, "Engine 1, Ladder 2, Medic 4, respond to a structure fire, 412 Oak Street, cross street Maple, caller reports smoke from the second floor."),
                  seg(10, 14, "Engine 1 responding."),
                  seg(95, 101, "Engine 1 on scene, two story residential, smoke showing from the second floor, establishing Oak command."),
                  seg(400, 406, "Oak command, fire is knocked down, primary search negative."),
                ],
              },
            },
          },
        },
      },
    };
  },
};

module.exports = { speechSettings, batchRequest, speechAdapter, sampleSpeech };
