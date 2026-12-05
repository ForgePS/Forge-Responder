/**
 * Per-department secrets in Google Secret Manager (server only).
 *
 * Firebase's defineSecret suits one secret per platform (NERIS, Twilio). State NEMSIS credentials are issued per
 * department, so they're stored as Secret Manager secrets created at runtime, through the Secret Manager REST API
 * with the functions' own service account (google-auth-library is already a dependency; no new package).
 * Firestore keeps only the secret's name and version.
 *
 * The functions' service account needs roles/secretmanager.admin (create secrets, add versions, read them).
 *
 * In the Functions emulator (and in tests) memorySecretStore() is used instead: nothing leaves the machine.
 */
const API = "https://secretmanager.googleapis.com/v1";
const SECRET_ID = /^[A-Za-z0-9_-]{1,255}$/;

class SecretStoreError extends Error {
  constructor(message, code = "unavailable") {
    super(message);
    this.name = "SecretStoreError";
    this.code = code;
  }
}

function secretIdFor(prefix, key) {
  const id = `${prefix}-${String(key || "").replace(/[^A-Za-z0-9_-]+/g, "_")}`.slice(0, 255);
  if (!SECRET_ID.test(id)) throw new SecretStoreError("Invalid secret name.", "invalid");
  return id;
}

/** Secret Manager over REST. `request` is a google-auth-library client's request() (injected for tests). */
function secretManagerStore({ projectId, request }) {
  if (!projectId) throw new SecretStoreError("No Google Cloud project is set for Secret Manager.", "config");
  const base = `${API}/projects/${projectId}/secrets`;
  const call = async (options) => {
    try {
      return (await request(options)).data;
    } catch (error) {
      const status = error?.response?.status || error?.code || 0;
      // Never include the request body (it holds the secret) in what's thrown.
      const e = new SecretStoreError(`Secret Manager request failed (${status || "network"}).`, status === 404 ? "not-found" : "unavailable");
      e.status = status;
      throw e;
    }
  };
  return {
    /** Store a new version (creating the secret first if needed). @returns {{ name, version }} */
    async put(secretId, value) {
      if (!SECRET_ID.test(secretId)) throw new SecretStoreError("Invalid secret name.", "invalid");
      try {
        await call({ url: `${base}?secretId=${secretId}`, method: "POST", data: { replication: { automatic: {} }, labels: { app: "forge-rms" } } });
      } catch (error) {
        if (error.status !== 409) throw error; // 409: it already exists
      }
      const data = await call({
        url: `${base}/${secretId}:addVersion`,
        method: "POST",
        data: { payload: { data: Buffer.from(String(value), "utf8").toString("base64") } },
      });
      return { name: secretId, version: String(data?.name || "").split("/").pop() || "latest" };
    },
    async get(secretId, version = "latest") {
      const data = await call({ url: `${base}/${secretId}/versions/${version}:access`, method: "GET" });
      return Buffer.from(String(data?.payload?.data || ""), "base64").toString("utf8");
    },
    async remove(secretId) {
      try {
        await call({ url: `${base}/${secretId}`, method: "DELETE" });
      } catch (error) {
        if (error.code !== "not-found") throw error;
      }
    },
  };
}

/** In-memory stand-in (emulator and tests). */
function memorySecretStore() {
  const secrets = new Map();
  return {
    async put(secretId, value) {
      const versions = secrets.get(secretId) || [];
      versions.push(String(value));
      secrets.set(secretId, versions);
      return { name: secretId, version: String(versions.length) };
    },
    async get(secretId, version = "latest") {
      const versions = secrets.get(secretId);
      if (!versions?.length) throw new SecretStoreError("Secret not found.", "not-found");
      const value = version === "latest" ? versions[versions.length - 1] : versions[Number(version) - 1];
      if (value === undefined) throw new SecretStoreError("Secret version not found.", "not-found");
      return value;
    },
    async remove(secretId) {
      secrets.delete(secretId);
    },
  };
}

let defaultStore = null;

/** The store for this process: Secret Manager when deployed, memory in the emulator. */
function getSecretStore() {
  if (defaultStore) return defaultStore;
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    defaultStore = memorySecretStore();
    return defaultStore;
  }
  const { GoogleAuth } = require("google-auth-library");
  const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || "{}").projectId;
  let client = null;
  defaultStore = secretManagerStore({
    projectId,
    request: async (options) => {
      client ||= await auth.getClient();
      return client.request(options);
    },
  });
  return defaultStore;
}

module.exports = { SecretStoreError, secretIdFor, secretManagerStore, memorySecretStore, getSecretStore };
