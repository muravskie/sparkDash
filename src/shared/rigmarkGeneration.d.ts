export const RIGMARK_GENERATION_PLAN: {
  groups: number[];
  promptRows: number[];
  outputs: number[];
  topLogprobs: number;
  repeats: number;
};
export const RIGMARK_VISIBLE_PROBE: "visible-v2";
export const RIGMARK_ANSWERS_PROBE: "answers-v3";
export const RIGMARK_ANSWER_MAX_TOKENS: 3072;
export const RIGMARK_ANSWER_FAMILIES: readonly [
  "Inkling-2-Mini",
  "Qwen4-35B-A3B",
  "NemoChonk-Nano-95B-A7B-Preview",
];

export function pythonJsonDumps(value: unknown): string;
export function rigmarkGenerationNonce(trial: string): string;
export function rigmarkAnswerFamily(modelId: unknown): (typeof RIGMARK_ANSWER_FAMILIES)[number] | null;
export function rigmarkGenerationProbe(modelId: unknown): "visible-v2" | "answers-v3";
export function rigmarkGenerationRequestCount(modelId: unknown): number;
export function rigmarkGenerationWork(modelId: unknown): number;
export function rigmarkVisiblePrompts(nonce: string): Array<Record<string, unknown>>;
export function rigmarkAnswerCases(family: string): Array<{
  task: string;
  expected: string;
  request: Record<string, unknown>;
}>;
export function visibleOrdinaryReply(row: Record<string, unknown> | null | undefined): boolean;
export function visibleAnswerReply(row: Record<string, unknown> | null | undefined): boolean;
export function generationOverlap(batch: Array<{ startS: number; endS: number }>, width: number): boolean;
export function rigmarkGenerationReadiness(generation: {
  probe: string;
  rows: Array<{ width: number; mode: string; responses: Array<Record<string, unknown>> }>;
}): Record<string, { paired: number; expected: number; exact: number | null; overlap: boolean; reasoning: number }>;
export function rigmarkGenerationReady(checks: Record<string, { paired: number; expected: number; overlap: boolean }>): boolean;
