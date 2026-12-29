/**
 * Context-fit rules shared by the Node benches and the React dialogs, so the UI never offers a
 * size the server then skips (or the reverse).
 *
 * A nominal size is a *target* prompt size; real tokenizers run up to ~1.2x over it, and the
 * reply needs room too, so a size fits when ceil(size * headroom) + reserve <= contextLength.
 * An unknown context (null/0) fits everything.
 */

/** Real prompts run ~1.0x (o200k) to ~1.2x (cl100k/Llama-3) of the nominal size. */
export const CONTEXT_TOKEN_HEADROOM = 1.2;
/** Quality bench long-context items reserve this many tokens for the reply. */
export const QUALITY_LONG_RESERVE_TOKENS = 512;
/**
 * Prefill bench: chat-template and tokenizer slack, plus the 8 generated tokens.
 * A full-window prompt built to the nominal size runs a few dozen tokens over
 * (the server counted 262197 for a 262144 target) and is then rejected because
 * prompt + max_tokens must fit. This reserve is what the builder leaves free.
 */
export const PREFILL_RESERVE_TOKENS = 128;

/**
 * @param {number} size nominal prompt tokens
 * @param {number | null | undefined} contextLength
 * @param {number} reserveTokens
 * @param {number} [headroom]
 */
export function sizeFitsContext(size, contextLength, reserveTokens, headroom = CONTEXT_TOKEN_HEADROOM) {
  const ctx = Number(contextLength);
  if (!Number.isFinite(ctx) || ctx <= 0) return true;
  return Math.ceil(Number(size) * headroom) + reserveTokens <= ctx;
}

/**
 * Quality-bench long-context size. A nominal size at the model's exact window is valid:
 * the prompt builder trims it by {@link QUALITY_LONG_RESERVE_TOKENS} for the answer.
 */
export function qualityLongFitsContext(size, contextLength) {
  const ctx = Number(contextLength);
  if (!Number.isFinite(ctx) || ctx <= 0) return true;
  const n = Math.ceil(Number(size));
  if (!(n >= 1)) return false;
  if (sizeFitsContext(n, ctx, QUALITY_LONG_RESERVE_TOKENS)) return true;
  const room = Math.floor(ctx) - QUALITY_LONG_RESERVE_TOKENS;
  // Keep the normal tokenizer headroom except for a preset that intentionally
  // targets essentially the whole advertised window.
  return n > room && n <= Math.floor(ctx) && room >= Math.floor(n * 0.98);
}

/**
 * Prompt target for a nominal Quality long-context size.
 * @param {number} targetTokens
 * @param {number | null | undefined} contextLength
 */
export function qualityLongAimTokens(targetTokens, contextLength) {
  const target = Math.max(8, Math.round(Number(targetTokens) || 0));
  const ctx = Number(contextLength);
  if (!Number.isFinite(ctx) || ctx <= 0) return target;
  const room = Math.floor(ctx) - QUALITY_LONG_RESERVE_TOKENS;
  if (room < 8) return target;
  return Math.min(target, room);
}

/**
 * Prefill bench size. The prompt is built from one-token filler words, so a size fits when it
 * is inside the window (no 1.2x factor — that would make the 128k chip unusable on a 128k model).
 * A size sitting on the window still fits: the builder shortens it by {@link PREFILL_RESERVE_TOKENS}
 * so the chat template and the reply have room. A size larger than the window does not.
 */
export function prefillFitsContext(size, contextLength) {
  const ctx = Number(contextLength);
  if (!Number.isFinite(ctx) || ctx <= 0) return true;
  const n = Math.ceil(Number(size));
  if (!(n >= 1)) return false;
  const room = Math.floor(ctx) - PREFILL_RESERVE_TOKENS;
  if (n <= room) return true;
  // Only claim the size still fits when the shortened prompt is this size, not a
  // different (much smaller) one wearing its label.
  return n <= Math.floor(ctx) && room >= Math.floor(n * 0.98);
}

/**
 * Tokens to build for a nominal size. Smaller sizes are unchanged. A size that would
 * crowd the context window is pulled down by the reserve so prompt + reply still fits.
 * @param {number} targetTokens
 * @param {number | null | undefined} contextLength
 */
export function prefillAimTokens(targetTokens, contextLength) {
  const target = Math.max(8, Math.round(Number(targetTokens) || 0));
  const ctx = Number(contextLength);
  if (!Number.isFinite(ctx) || ctx <= 0) return target;
  const room = Math.floor(ctx) - PREFILL_RESERVE_TOKENS;
  if (room < 8) return target;
  return Math.min(target, room);
}
