export const RIGMARK_DEFAULT_MAX_TOKENS: 8192;
export const RIGMARK_MIN_MAX_TOKENS: 256;
export const RIGMARK_PROMPT_RESERVE: 512;
export const RIGMARK_UNKNOWN_CONTEXT_CAP: 1048576;

export function parseRigmarkContextLength(raw: unknown): number | null;
export function rigmarkOutputCeiling(contextLength?: unknown): number;
export function rigmarkMaxTokenChoices(contextLength?: unknown): number[];
export function defaultRigmarkMaxTokens(contextLength?: unknown): number;
export function normalizeRigmarkMaxTokens(raw: unknown, contextLength?: unknown): number;
