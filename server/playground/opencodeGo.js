/**
 * OpenCode Go catalog and chat relay.
 *
 * The live list is GET https://opencode.ai/inference/go/v1/models (no key).
 * That payload is only ids. Names, features, and per-1M prices are joined from
 * the OpenCode catalog at models.dev. Chat is the OpenAI-compatible
 * /v1/chat/completions URL, which answers 401 "Go requires a credential"
 * until a key, a non-generic user agent, and x-opencode-session are present.
 * Models that reject that protocol are translated in goProtocols.js. The
 * first-byte wait is capped at 300s because a throttled
 * Go request otherwise sits until Cloudflare returns 524.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Agent } from "undici";
import { goProtocol, proxyAdaptedGoStream } from "./goProtocols.js";
import { isOpencodeFreeTier, streamOpencodeCli } from "./opencodeCli.js";
import { chatPayload, proxyChatStream } from "./passthrough.js";

export const OPENCODE_GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models";
export const OPENCODE_MODELS_URL = "https://opencode.ai/zen/v1/models";
export const OPENCODE_GO_CATALOG_URL = "https://models.dev/api.json";
export const OPENCODE_GO_USER_AGENT = "sparkdash/1.0";
const DEFAULT_BASE = "https://opencode.ai/inference/go";
const OPENCODE_BASE = "https://opencode.ai/inference/openai";
const CACHE_MS = 5 * 60 * 1000;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,128}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,128}$/;

const goDispatcher = new Agent({
  headersTimeout: 300_000,
  bodyTimeout: 0,
});

/** @type {Record<string, { at: number, models: object[] } | null>} */
const catalogCaches = { "opencode-go": null, opencode: null };

/**
 * @param {string} value
 */
function clean(value) {
  return String(value ?? "").trim();
}

/**
 * @param {string} value
 */
function headerSafe(value) {
  return value.length > 0 && value.length < 4096 && !/[\r\n]/.test(value);
}

/**
 * @param {string} message
 * @param {number} status
 */
function fail(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * @param {unknown} entry
 */
function tokenFromEntry(entry) {
  if (typeof entry === "string") return headerSafe(entry.trim()) ? entry.trim() : "";
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "";
  for (const key of ["access", "token", "apiKey", "key"]) {
    const value = entry[key];
    if (typeof value === "string" && headerSafe(value.trim())) return value.trim();
  }
  return "";
}

/**
 * @param {string} file
 * @param {{ statSync?: typeof fs.statSync, readFileSync?: typeof fs.readFileSync }} io
 */
function readKeyFile(file, io) {
  let stat;
  try {
    stat = io.statSync(file);
  } catch {
    return { key: null, error: "OpenCode Go key file is not readable" };
  }
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
    return { key: null, error: "OpenCode Go key file must be mode 600" };
  }
  let text;
  try {
    text = io.readFileSync(file, "utf8");
  } catch {
    return { key: null, error: "OpenCode Go key file is not readable" };
  }
  const key = String(text).trim();
  if (!headerSafe(key)) return { key: null, error: "OpenCode Go key file is empty" };
  return { key, error: null };
}

/**
 * GO-LEARN names opencode-go-console in ~/.pi/agent/auth.json. That entry is
 * absent on this host today; the reader still accepts it when it appears.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {{ statSync?: typeof fs.statSync, readFileSync?: typeof fs.readFileSync, existsSync?: typeof fs.existsSync }} io
 */
function readLegacyAuth(env, io) {
  const configured = clean(env.OPENCODE_GO_AUTH_FILE);
  const file = configured || path.join(os.homedir(), ".pi", "agent", "auth.json");
  if (!configured && !io.existsSync(file)) return "";
  let text;
  try {
    text = io.readFileSync(file, "utf8");
  } catch {
    return "";
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return "";
  }
  if (!data || typeof data !== "object") return "";
  return tokenFromEntry(data["opencode-go-console"]);
}

/**
 * Console auth login stores an OAuth access token in OpenCode's database.
 * The dashboard container sees the host copy through HOST_ROOT_PATH.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {{ existsSync?: typeof fs.existsSync, readdirSync?: typeof fs.readdirSync, statSync?: typeof fs.statSync }} io
 */
function opencodeDbPaths(env, io) {
  /** @type {string[]} */
  const found = [];
  const add = (file) => {
    if (!file || found.includes(file)) return;
    try {
      if (io.existsSync(file)) found.push(file);
    } catch {
      /* skip unreadable parents */
    }
  };
  const configured = clean(env.OPENCODE_DB);
  if (configured) {
    add(configured);
    return found;
  }
  add(path.join(os.homedir(), ".local", "share", "opencode", "opencode.db"));
  const root = clean(env.HOST_ROOT_PATH);
  if (!root || !io.readdirSync) return found;
  add(path.join(root, "root", ".local", "share", "opencode", "opencode.db"));
  try {
    for (const name of io.readdirSync(path.join(root, "home"))) {
      add(path.join(root, "home", name, ".local", "share", "opencode", "opencode.db"));
    }
  } catch {
    /* no host home directory */
  }
  return found;
}

/**
 * @param {string} file
 * @returns {{ key: string } | { expired: true } | null}
 */
function readOpencodeDbFile(file) {
  /** @type {InstanceType<typeof DatabaseSync> | undefined} */
  let db;
  try {
    const href = pathToFileURL(file).href;
    db = new DatabaseSync(`${href}?mode=ro`, { readOnly: true });
    const row = db.prepare(
      "SELECT value FROM credential WHERE integration_id = 'opencode' AND active = 1 ORDER BY time_updated DESC LIMIT 1",
    ).get();
    if (!row || typeof row.value !== "string") return null;
    const data = JSON.parse(row.value);
    const access = typeof data?.access === "string" ? data.access.trim() : "";
    if (!headerSafe(access)) return null;
    const expires = Number(data?.expires);
    if (Number.isFinite(expires) && expires > 0) {
      const ms = expires < 1e12 ? expires * 1000 : expires;
      if (ms < Date.now() - 30_000) return { expired: true };
    }
    return { key: access };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ existsSync?: typeof fs.existsSync, readdirSync?: typeof fs.readdirSync, statSync?: typeof fs.statSync }} io
 */
function readOpencodeConsole(env, io) {
  const paths = opencodeDbPaths(env, io).sort((a, b) => {
    try {
      return io.statSync(b).mtimeMs - io.statSync(a).mtimeMs;
    } catch {
      return 0;
    }
  });
  let expired = false;
  for (const file of paths) {
    const found = readOpencodeDbFile(file);
    if (found && "key" in found) return { key: found.key, error: null };
    if (found && "expired" in found) expired = true;
  }
  if (expired) return { key: null, error: "OpenCode console login expired. Run console auth login again." };
  return null;
}

/**
 * The console token stays on the server. An explicit key or key file wins,
 * then the OpenCode console login database, then the older Pi auth entry.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ statSync?: typeof fs.statSync, readFileSync?: typeof fs.readFileSync, existsSync?: typeof fs.existsSync, readdirSync?: typeof fs.readdirSync }} [io]
 */
export function loadOpencodeGoKey(env = process.env, io = fs) {
  for (const name of ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"]) {
    const direct = clean(env[name]);
    if (headerSafe(direct)) return { key: direct, error: null };
  }
  const file = clean(env.OPENCODE_GO_KEY_FILE);
  if (file) return readKeyFile(file, io);
  // A stubbed filesystem must not open the real host database.
  if (io === fs || clean(env.OPENCODE_DB)) {
    const consoleLogin = readOpencodeConsole(env, io);
    if (consoleLogin?.key || consoleLogin?.error) return consoleLogin;
  }
  const legacy = readLegacyAuth(env, io);
  if (legacy) return { key: legacy, error: null };
  return { key: null, error: "OpenCode Go API key is not configured" };
}

/**
 * @param {number} n
 */
function money(n) {
  const precise = n.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  const decimals = precise.includes(".") ? precise.split(".")[1].length : 0;
  return decimals <= 2 ? `$${n.toFixed(2)}` : `$${precise}`;
}

/**
 * @param {number | undefined} n
 */
function contextLabel(n) {
  if (!Number.isInteger(n) || n <= 0) return null;
  if (n >= 1_000_000) {
    const millions = n / 1_000_000;
    const text = Number.isInteger(millions) ? String(millions) : millions.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
    return `${text}M ctx`;
  }
  return `${Math.round(n / 1000)}K ctx`;
}

/**
 * @param {object | null | undefined} info
 */
function capabilityLabels(info) {
  /** @type {string[]} */
  const features = [];
  if (info?.tool_call) features.push("tools");
  if (info?.reasoning) features.push("reasoning");
  if (info?.structured_output) features.push("structured");
  const inputs = info?.modalities?.input;
  if (Array.isArray(inputs)) {
    if (inputs.includes("image")) features.push("vision");
    if (inputs.includes("audio")) features.push("audio");
    if (inputs.includes("video")) features.push("video");
  }
  return features;
}

/**
 * @param {object | null | undefined} info
 */
function featuresOf(info) {
  const features = capabilityLabels(info);
  const context = contextLabel(info?.limit?.context);
  if (context) features.push(context);
  return features;
}

/**
 * Context size without the "ctx" suffix, for the model table column.
 * @param {number | undefined} n
 */
function contextCell(n) {
  const label = contextLabel(n);
  return label ? label.replace(/ ctx$/, "") : null;
}

/**
 * @param {object | null | undefined} cost
 */
export function publicCost(cost) {
  if (!cost || typeof cost !== "object") return null;
  const input = cost.input;
  const output = cost.output;
  if (typeof input !== "number" || !Number.isFinite(input) || typeof output !== "number" || !Number.isFinite(output)) return null;
  /** @type {{ input: number, output: number, cache_read?: number, cache_write?: number }} */
  const out = { input, output };
  if (typeof cost.cache_read === "number" && Number.isFinite(cost.cache_read)) out.cache_read = cost.cache_read;
  if (typeof cost.cache_write === "number" && Number.isFinite(cost.cache_write)) out.cache_write = cost.cache_write;
  return out;
}

/**
 * @param {object | null | undefined} cost
 */
export function priceLabel(cost) {
  const priced = publicCost(cost);
  if (!priced) return null;
  const cacheRead = priced.cache_read ?? 0;
  const cacheWrite = priced.cache_write ?? 0;
  if (priced.input === 0 && priced.output === 0 && cacheRead === 0 && cacheWrite === 0) return "free";
  const parts = [`${money(priced.input)} in`, `${money(priced.output)} out`];
  if (cacheRead > 0) parts.push(`${money(cacheRead)} cache`);
  if (cacheWrite > 0) parts.push(`${money(cacheWrite)} cache write`);
  return `${parts.join(" / ")} per 1M`;
}

/**
 * Fallback monthly usage for the $10 Go plan, used only when the live
 * models payload has no `go.monthly_usage`. Infinity is an unlimited free
 * model. Ids absent from that table stay unset.
 * @type {Record<string, number>}
 */
export const GO_PLAN_ALLOWANCE = {
  "glm-5.3-flash": 60,
  "glm-5.3": 200,
  "glm-5.3-fast": 20,
  "glm-5.4": 15,
  "kimi-k3": 15,
  "kimi-k3.1-pro": 60,
  "kimi-k3.1-pro-fast": 20,
  "kimi-k3.2-flash": 15,
  "longcat-2.5": 60,
  "step-5": 15,
  "beam-contributor": Infinity,
  "iceman-contributor-free": Infinity,
  "mimo-v2.6-flash": 60,
  "mimo-v2.6-pro": 15,
  "minimax-m3.1-flash": 20,
  "minimax-m3": 60,
  "minimax-m4": 15,
  "qwen3.8-max": 15,
  "qwen3.8-flash": 30,
  "qwen3.7-plus": 60,
  "qwen4-max": 15,
  "deepseek-v4.1-flash": 100,
  "deepseek-v4.1-flash-fast": 20,
  "deepseek-v4-pro": 15,
  hy4: 60,
  "hy4-flash": 100,
  "grok-4.7": 15,
  "gpt-6-luna": 15,
  "gpt-5.6-luna": 15,
  "claude-haiku-5-5": 15,
  "gemini-4-argon": 15,
  "muse-ember-1.1": 60,
  "subq-savant-1.4": 60,
  "subq-savant-1.5": 60,
  "jev-1.14": 10,
  "jev-1.16": 10,
  "gemini-decision-1": 10,
  "gemini-decision-2": 10,
  "gpt-6-luna-decision": 10,
  "text-embedding-3-small": 10,
  "qwen3-embedding-8b": 10,
  "gemini-embedding-2": 10,
};

/**
 * @param {string} id
 * @returns {string | null}
 */
export function goAllowanceLabel(id) {
  if (!Object.prototype.hasOwnProperty.call(GO_PLAN_ALLOWANCE, id)) return null;
  const amount = GO_PLAN_ALLOWANCE[id];
  return Number.isFinite(amount) ? `$${amount}` : "Unlimited";
}

/**
 * Live Go models publish `go.monthly_usage.go` for the $10 plan. A present
 * `go` object with a null usage table is an unlimited free model.
 * @param {object | null | undefined} item
 * @returns {string | null}
 */
export function goAllowanceFromLive(item) {
  const go = item?.go;
  if (!go || typeof go !== "object" || Array.isArray(go)) return null;
  const usage = go.monthly_usage;
  if (usage == null) return "Unlimited";
  if (typeof usage !== "object" || Array.isArray(usage)) return null;
  const amount = usage.go;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return null;
  return `$${amount}`;
}

/**
 * @param {string} id
 * @param {object} info
 */
export function presentOpencodeGoModel(id, info = {}) {
  const name = typeof info.name === "string" && info.name.trim() ? info.name.trim() : id;
  const features = featuresOf(info);
  const price = priceLabel(info.cost);
  return {
    id,
    name,
    features: capabilityLabels(info),
    context: contextCell(info?.limit?.context),
    line: [name, features.length ? features.join(", ") : null, price].filter(Boolean).join(" · "),
    cost: publicCost(info.cost),
  };
}

/**
 * Live ids win. Catalog metadata fills the line. Ids that are only in the
 * catalog are omitted, and live ids with no metadata stay as the bare id.
 *
 * @param {{ data?: { id?: string }[] } | null | undefined} live
 * @param {Record<string, object> | null | undefined} metadata
 * @param {{ allowances?: boolean }} [opts]
 */
export function buildOpencodeGoCatalog(live, metadata, opts = {}) {
  const meta = metadata && typeof metadata === "object" ? metadata : {};
  const rows = [];
  const data = Array.isArray(live?.data) ? live.data : [];
  for (const item of data) {
    const id = item?.id;
    if (typeof id !== "string" || !MODEL_ID.test(id)) continue;
    const row = presentOpencodeGoModel(id, meta[id] || {});
    if (opts.allowances) row.allowance = goAllowanceFromLive(item) ?? goAllowanceLabel(id);
    rows.push(row);
  }
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return rows;
}

export function clearOpencodeGoCache() {
  catalogCaches["opencode-go"] = null;
}

export function clearOpencodeCache() {
  catalogCaches.opencode = null;
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
export function opencodeGoBase(env = process.env) {
  const configured = clean(env.OPENCODE_GO_BASE_URL);
  return (configured || DEFAULT_BASE).replace(/\/$/, "");
}

/**
 * Live ids win. Names and prices come from one provider inside models.dev.
 *
 * @param {{
 *   provider: "opencode-go" | "opencode",
 *   modelsUrl: string,
 *   catalogKey: string,
 *   unavailable: string,
 * }} spec
 * @param {{ fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv, io?: typeof fs, now?: number, refresh?: boolean, cacheSlot?: { value: { at: number, models: object[] } | null } }} [opts]
 */
async function loadHostedCatalog(spec, opts = {}) {
  const env = opts.env || process.env;
  const io = opts.io || fs;
  const now = opts.now || Date.now();
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const cached = opts.cacheSlot ? opts.cacheSlot.value : catalogCaches[spec.provider];
  let models = !opts.refresh && cached && now >= cached.at && now - cached.at < CACHE_MS ? cached.models : null;
  if (!models) {
    const liveRes = await fetchImpl(spec.modelsUrl, {
      headers: { Accept: "application/json", "User-Agent": OPENCODE_GO_USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    if (!liveRes.ok) throw fail(spec.unavailable, 502);
    const live = await liveRes.json();
    /** @type {Record<string, object>} */
    let metadata = {};
    try {
      const catalogRes = await fetchImpl(OPENCODE_GO_CATALOG_URL, {
        headers: { Accept: "application/json", "User-Agent": OPENCODE_GO_USER_AGENT },
        signal: AbortSignal.timeout(20_000),
      });
      if (catalogRes.ok) {
        const catalog = await catalogRes.json();
        const modelsById = catalog?.[spec.catalogKey]?.models;
        if (modelsById && typeof modelsById === "object") metadata = modelsById;
      }
    } catch {
      metadata = {};
    }
    models = buildOpencodeGoCatalog(live, metadata, { allowances: spec.provider === "opencode-go" });
    const entry = { at: now, models };
    if (opts.cacheSlot) opts.cacheSlot.value = entry;
    else if (!opts.fetchImpl) catalogCaches[spec.provider] = entry;
  }
  const key = loadOpencodeGoKey(env, io);
  return {
    provider: spec.provider,
    credential: Boolean(key.key),
    models,
  };
}

/**
 * @param {{ fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv, io?: typeof fs, now?: number, refresh?: boolean, cacheSlot?: { value: { at: number, models: object[] } | null } }} [opts]
 */
export function loadOpencodeGoCatalog(opts = {}) {
  return loadHostedCatalog({
    provider: "opencode-go",
    modelsUrl: OPENCODE_GO_MODELS_URL,
    catalogKey: "opencode-go",
    unavailable: "OpenCode Go model list is unavailable",
  }, opts);
}

/**
 * The OpenCode provider, the list behind /models. DeepSeek V4.1 Flash Free
 * is here. It is not on the Go gateway.
 *
 * @param {{ fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv, io?: typeof fs, now?: number, refresh?: boolean, cacheSlot?: { value: { at: number, models: object[] } | null } }} [opts]
 */
export function loadOpencodeCatalog(opts = {}) {
  return loadHostedCatalog({
    provider: "opencode",
    modelsUrl: OPENCODE_MODELS_URL,
    catalogKey: "opencode",
    unavailable: "OpenCode model list is unavailable",
  }, opts);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function opencodeBase(env = process.env) {
  const configured = clean(env.OPENCODE_BASE_URL);
  return (configured || OPENCODE_BASE).replace(/\/$/, "");
}

/**
 * Drop engine-only fields. A reasoning effort set for a local template is
 * sent as the OpenAI field Go models accept.
 *
 * @param {unknown} body
 */
export function goChatBody(body) {
  const payload = chatPayload(body);
  delete payload.thinking_budget;
  delete payload.thinking_token_budget;
  const kwargs = payload.chat_template_kwargs;
  if (kwargs && typeof kwargs === "object" && !Array.isArray(kwargs)) {
    if (payload.reasoning_effort == null && typeof kwargs.reasoning_effort === "string") {
      payload.reasoning_effort = kwargs.reasoning_effort;
    }
  }
  delete payload.chat_template_kwargs;
  return payload;
}

/**
 * @param {{
 *   res: import("express").Response,
 *   body: object,
 *   signal: AbortSignal,
 *   env?: NodeJS.ProcessEnv,
 *   io?: typeof fs,
 *   turn?: object | null,
 * }} opts
 */
export async function handleOpencodeGoStream(opts) {
  const env = opts.env || process.env;
  const loaded = loadOpencodeGoKey(env, opts.io || fs);
  if (!loaded.key) throw fail(loaded.error || "OpenCode Go API key is not configured", 503);
  const modelId = typeof opts.body?.modelId === "string" ? opts.body.modelId.trim() : "";
  if (!MODEL_ID.test(modelId)) throw fail("Choose an OpenCode Go model", 400);
  const sessionId = typeof opts.body?.sessionId === "string" ? opts.body.sessionId.trim() : "";
  if (!SESSION_ID.test(sessionId)) throw fail("OpenCode Go requires a conversation session", 400);
  const extraHeaders = {
    "User-Agent": OPENCODE_GO_USER_AGENT,
    "x-opencode-session": sessionId,
  };
  const stream = {
    res: opts.res,
    baseUrl: opencodeGoBase(env),
    apiKey: loaded.key,
    modelId,
    body: goChatBody(opts.body),
    signal: opts.signal,
    extraHeaders,
    dispatcher: goDispatcher,
    turn: opts.turn || null,
  };
  if (goProtocol(modelId) === "chat") {
    await proxyChatStream({ ...stream, engine: null });
    return;
  }
  await proxyAdaptedGoStream(stream);
}

/**
 * Chat for the OpenCode provider. Free-tier ids go through the OpenCode CLI.
 * Paid models use the HTTP API and the console key.
 *
 * @param {{
 *   res: import("express").Response,
 *   body: object,
 *   signal: AbortSignal,
 *   env?: NodeJS.ProcessEnv,
 *   io?: typeof fs,
 * }} opts
 */
export async function handleOpencodeStream(opts) {
  const env = opts.env || process.env;
  const modelId = typeof opts.body?.modelId === "string" ? opts.body.modelId.trim() : "";
  if (!MODEL_ID.test(modelId)) throw fail("Choose an OpenCode model", 400);
  if (modelId === "minimax-m3.1-flash-free" || modelId === "beam-free" || modelId === "longcat-2.5-preview-free") {
    await handleOpencodeGoStream(opts);
    return;
  }
  if (isOpencodeFreeTier(modelId, catalogCaches.opencode?.models)) {
    await streamOpencodeCli({ res: opts.res, modelId, body: opts.body, signal: opts.signal, env, turn: opts.turn || null });
    return;
  }
  const loaded = loadOpencodeGoKey(env, opts.io || fs);
  if (!loaded.key) throw fail(loaded.error || "OpenCode API key is not configured", 503);
  const sessionId = typeof opts.body?.sessionId === "string" ? opts.body.sessionId.trim() : "";
  if (!SESSION_ID.test(sessionId)) throw fail("OpenCode requires a conversation session", 400);
  await proxyChatStream({
    res: opts.res,
    baseUrl: opencodeBase(env),
    apiKey: loaded.key,
    modelId,
    body: goChatBody(opts.body),
    signal: opts.signal,
    extraHeaders: {
      "User-Agent": OPENCODE_GO_USER_AGENT,
      "x-opencode-session": sessionId,
    },
    dispatcher: goDispatcher,
    engine: null,
    turn: opts.turn || null,
  });
}
