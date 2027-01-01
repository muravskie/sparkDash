/**
 * RigMark output-cap choices. The Protocol 6 receipt defaults to 8,192; the picklist can
 * rise to the tokens the model context still has after a prompt reserve.
 */

export const RIGMARK_DEFAULT_MAX_TOKENS = 8192;
export const RIGMARK_MIN_MAX_TOKENS = 256;
export const RIGMARK_PROMPT_RESERVE = 512;
/** Used when the engine does not report a context window. */
export const RIGMARK_UNKNOWN_CONTEXT_CAP = 1_048_576;

export function parseRigmarkContextLength(raw) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  if (typeof raw !== "string") return null;
  const match = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(raw.trim().replace(/,/g, ""));
  if (!match) return null;
  const unit = match[2] ? match[2].toLowerCase() : "";
  const value = Number(match[1]) * (unit === "k" ? 1024 : unit === "m" ? 1_048_576 : 1);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export function rigmarkOutputCeiling(contextLength) {
  const context = parseRigmarkContextLength(contextLength);
  if (context == null) return RIGMARK_UNKNOWN_CONTEXT_CAP;
  const room = context - RIGMARK_PROMPT_RESERVE;
  return Math.max(1, Math.min(context, Math.max(RIGMARK_MIN_MAX_TOKENS, room)));
}

export function rigmarkMaxTokenChoices(contextLength) {
  const ceiling = rigmarkOutputCeiling(contextLength);
  const choices = [];
  for (let value = 1024; value <= ceiling; value *= 2) choices.push(value);
  if (RIGMARK_DEFAULT_MAX_TOKENS <= ceiling && !choices.includes(RIGMARK_DEFAULT_MAX_TOKENS)) {
    choices.push(RIGMARK_DEFAULT_MAX_TOKENS);
  }
  if (!choices.includes(ceiling)) choices.push(ceiling);
  return [...new Set(choices)].sort((a, b) => a - b);
}

export function defaultRigmarkMaxTokens(contextLength) {
  return Math.min(RIGMARK_DEFAULT_MAX_TOKENS, rigmarkOutputCeiling(contextLength));
}

export function normalizeRigmarkMaxTokens(raw, contextLength) {
  const ceiling = rigmarkOutputCeiling(contextLength);
  if (raw == null || raw === "") return defaultRigmarkMaxTokens(contextLength);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    const err = new Error(`Max tokens must be an integer from 1 to ${ceiling}`);
    err.status = 400;
    throw err;
  }
  if (value > ceiling) {
    const err = new Error(`Max tokens ${value} exceeds the ${ceiling}-token output room for this model`);
    err.status = 400;
    throw err;
  }
  return value;
}
