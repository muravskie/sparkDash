/**
 * Turn a Playground provider selection into the HTTP target a benchmark runs.
 *
 * Keys stay on the server. The bench speaks OpenAI chat completions, so a
 * model that needs the OpenCode CLI or a non-chat Go protocol is refused
 * instead of being measured against the wrong API.
 */

import fs from "node:fs";
import { randomUUID } from "node:crypto";
import {
  OPENCODE_GO_USER_AGENT,
  loadOpencodeGoKey,
  opencodeBase,
  opencodeGoBase,
} from "./opencodeGo.js";
import { loadOpenRouterKey, openRouterBase } from "./openrouter.js";
import { goProtocol } from "./goProtocols.js";
import { isOpencodeFreeTier } from "./opencodeCli.js";

const OPENROUTER_ID = /^~?[A-Za-z0-9][A-Za-z0-9._:/-]{0,180}$/;
const GO_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,128}$/;

/** Free OpenCode ids that the playground sends to the Go gateway, not the CLI. */
const GO_DIRECT_FREE = new Set([
  "minimax-m3.1-flash-free",
  "beam-free",
  "longcat-2.5-preview-free",
]);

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
 * @param {string} baseUrl
 * @param {string} apiKey
 * @param {Record<string, string> | null} extraHeaders
 */
function pack(baseUrl, apiKey, extraHeaders) {
  const url = new URL(baseUrl);
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  return {
    baseUrl: baseUrl.replace(/\/$/, ""),
    apiKey,
    extraHeaders,
    providerChat: true,
    host: url.hostname,
    port,
    tls: url.protocol === "https:",
  };
}

/**
 * @param {unknown} provider
 * @param {unknown} modelId
 * @param {NodeJS.ProcessEnv} [env]
 * @param {typeof fs} [io]
 */
export async function resolveBenchProvider(provider, modelId, env = process.env, io = fs) {
  const id = typeof provider === "string" ? provider.trim() : "";
  const model = typeof modelId === "string" ? modelId.trim() : "";
  if (id === "openrouter") {
    if (!OPENROUTER_ID.test(model)) throw fail("Choose an OpenRouter model", 400);
    const loaded = loadOpenRouterKey(env);
    if (!loaded.key) throw fail(loaded.error || "OpenRouter API key is not configured", 503);
    return pack(openRouterBase(env), loaded.key, {
      "User-Agent": "sparkdash/1.0",
      "X-Title": "sparkDash",
    });
  }
  if (id === "opencode-go" || id === "opencode") {
    if (!GO_ID.test(model)) throw fail(id === "opencode-go" ? "Choose an OpenCode Go model" : "Choose an OpenCode model", 400);
    if (id === "opencode" && isOpencodeFreeTier(model)) {
      throw fail("This OpenCode model is served by the CLI, which the benchmark cannot drive. Pick a paid model or an OpenCode Go model.", 400);
    }
    if (goProtocol(model) !== "chat") {
      throw fail(`${model} does not speak the chat-completions API this benchmark uses.`, 400);
    }
    const loaded = loadOpencodeGoKey(env, io);
    if (!loaded.key) throw fail(loaded.error || "OpenCode API key is not configured", 503);
    const base = id === "opencode-go" || GO_DIRECT_FREE.has(model) ? opencodeGoBase(env) : opencodeBase(env);
    return pack(base, loaded.key, {
      "User-Agent": OPENCODE_GO_USER_AGENT,
      "x-opencode-session": `bench-${randomUUID()}`,
    });
  }
  throw fail("Unknown provider", 400);
}
