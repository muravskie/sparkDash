/**
 * Per-benchmark HTTP extras for a hosted provider.
 *
 * A provider bench resolves its URL once, then every later fetch in that job
 * (probe, warmup, measured stream) has to carry the same session headers and
 * the same chat-body rewrite. AsyncLocalStorage keeps that off each call site.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** @type {AsyncLocalStorage<{ extraHeaders: Record<string, string> | null, providerChat: boolean }>} */
export const benchTransport = new AsyncLocalStorage();

/**
 * Bind provider headers and chat-body rewriting to the rest of this async job.
 * @param {{ extraHeaders?: Record<string, string> | null, providerChat?: boolean } | null | undefined} target
 */
export function adoptBenchTarget(target) {
  if (!target?.baseUrl && !target?.extraHeaders && !target?.providerChat) return;
  benchTransport.enterWith({
    extraHeaders: target.extraHeaders && typeof target.extraHeaders === "object" ? { ...target.extraHeaders } : null,
    providerChat: Boolean(target.providerChat),
  });
}

/**
 * @param {Record<string, string>} headers
 */
export function benchHeaders(headers) {
  const extra = benchTransport.getStore()?.extraHeaders;
  if (!extra) return headers;
  return { ...headers, ...extra };
}

/**
 * Hosted chat APIs reject local engine fields. Lift a reasoning effort out of
 * chat_template_kwargs, then drop the template object.
 * @param {Record<string, unknown>} body
 */
export function adaptProviderBody(body) {
  const ctx = benchTransport.getStore();
  if (!ctx?.providerChat || !body || typeof body !== "object" || Array.isArray(body)) return body;
  const payload = { ...body };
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
