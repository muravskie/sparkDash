export const RIGMARK_PROTOCOL_VERSION: 6;
export const RIGMARK_DECODE_GENERATOR: "varied-v1";
export const RIGMARK_COMPARISON_ID: "sparkmodelbench-v1";
export const RIGMARK_SEED: 20260905;
export const RIGMARK_DECODE_RUNS: 5;
export const RIGMARK_DECODE_CAP: 8192;
export const RIGMARK_SYSTEM_PROMPT: string;
export const RIGMARK_LANES: readonly ["code", "prose", "structured"];
export const RIGMARK_TEMPERATURES: readonly [0, 0.2, 0.7, 1];
export const RIGMARK_EFFORTS: readonly ["", "low", "medium", "high", "xhigh"];

export type RigMarkLane = (typeof RIGMARK_LANES)[number];
export type RigMarkEffort = (typeof RIGMARK_EFFORTS)[number];

export interface RigMarkSpec {
  a: string;
  b: string;
  start: number;
}

export interface RigMarkCase {
  kind: RigMarkLane;
  run: number;
  prompt: string;
  spec: RigMarkSpec | null;
  nonce: string;
  userContent: string;
}

export interface RigMarkGate {
  valid: boolean;
  error?: string;
}

export interface RigMarkSweepCell {
  thinking: boolean;
  effort: RigMarkEffort | "";
  temperature: number;
  lanes: RigMarkLane[];
  receipt: boolean;
  protocol5: boolean;
}

export function sha256Hex(text: string): string;
export function rigmarkNonce(comparisonId: string, kind: string, run: number): string;
export function rigmarkCases(trial: string, comparisonId?: string): RigMarkCase[];
export function parseJsonUnique(text: string, options?: { integersOnly?: boolean }): unknown;
export function gateRigmarkSample(row: Record<string, unknown>, spec: RigMarkSpec | null): RigMarkGate;
export function summariseRates(values: number[]): { median: number | null; minimum: number | null; maximum: number | null };
export function isProtocolReceiptCell(cell: { temperature: number; thinking: boolean; effort: string; maxTokens?: number }): boolean;
export function isProtocol5Cell(cell: { temperature: number; thinking: boolean; effort: string; maxTokens?: number }): boolean;
export function rigmarkSweepCells(selection?: {
  lanes?: string[];
  thinkings?: boolean[];
  efforts?: string[];
  temperatures?: number[];
  maxTokens?: number;
}): RigMarkSweepCell[];
export function rigmarkRequestCount(cells: RigMarkSweepCell[], laneCount?: number): number;
export function normalizeRigmarkLanes(raw: unknown): RigMarkLane[];
