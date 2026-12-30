/**
 * Map a Playground provider onto Tool Eval Bench connection options.
 *
 * The browser sends only the provider id and model. The key stays on the
 * server. OpenCode Go needs a per-conversation session header; TEB mints
 * that id when `--session-header` names `x-opencode-session`.
 */

import { resolveBenchProvider } from "../playground/benchProvider.js";

const SESSION_HEADER = "x-opencode-session";

/**
 * @param {unknown} provider
 * @param {unknown} modelId
 * @param {NodeJS.ProcessEnv} [env]
 * @param {typeof import("node:fs")} [io]
 */
export async function toolEvalPlaygroundOptions(provider, modelId, env = process.env, io) {
  const resolved = await resolveBenchProvider(provider, modelId, env, io);
  const model = typeof modelId === "string" ? modelId.trim() : "";
  /** @type {string[]} */
  const headers = [];
  let sessionHeader = "";
  for (const [name, value] of Object.entries(resolved.extraHeaders || {})) {
    if (name.toLowerCase() === SESSION_HEADER) {
      sessionHeader = SESSION_HEADER;
      continue;
    }
    headers.push(`${name}=${value}`);
  }
  return {
    "base-url": resolved.baseUrl,
    model,
    "api-key": resolved.apiKey,
    ...(headers.length ? { header: headers } : {}),
    ...(sessionHeader ? { "session-header": sessionHeader } : {}),
  };
}
