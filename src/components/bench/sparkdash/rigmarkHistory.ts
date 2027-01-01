import type { RigMarkBenchJob, RigMarkCellResult, RigMarkLane } from "../../../api/types";

function finite(values: Array<number | null | undefined>): number[] {
  return values.filter((value): value is number => Number.isFinite(value));
}

function median(values: number[]): number | null {
  const ordered = [...values].sort((a, b) => a - b);
  if (!ordered.length) return null;
  const mid = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function rigmarkCellIsReceipt(cell: { receipt?: boolean; protocol5?: boolean } | null | undefined): boolean {
  return Boolean(cell?.receipt || cell?.protocol5);
}

/** Protocol receipt cell when the run has one, otherwise the first cell with samples. */
export function rigmarkReceiptCell(job: RigMarkBenchJob): RigMarkCellResult | null {
  return job.results.find((cell) => rigmarkCellIsReceipt(cell))
    ?? job.results.find((cell) => cell.samples.length > 0)
    ?? job.results[0]
    ?? null;
}

export function rigmarkProtocolNumber(job: RigMarkBenchJob): 5 | 6 {
  return Number(job.config.protocol) === 5 ? 5 : 6;
}

/** Lane median from the saved summary, or from the cell samples when the summary is missing. */
export function rigmarkLaneMedian(cell: RigMarkCellResult | null, lane: RigMarkLane): number | null {
  const stored = cell?.lanes[lane]?.decodeTps.median;
  if (stored != null && Number.isFinite(stored)) return stored;
  return median(finite((cell?.samples ?? []).filter((sample) => sample.kind === lane).map((sample) => sample.decodeTps)));
}

export function formatRigmarkRate(value: number | null): string {
  return value == null ? "—" : `${value.toFixed(1)} tok/s`;
}

function thinkingText(values: boolean[]): string {
  const on = values.includes(true);
  const off = values.includes(false);
  if (on && off) return "on/off";
  if (off) return "off";
  return "on";
}

/** Compact thinking · effort · temperature · max-tokens label for a saved run. */
export function rigmarkModeLabel(job: RigMarkBenchJob): string {
  const cells = job.config.cells?.length ? job.config.cells : job.results;
  const thinkings = job.config.thinkings?.length
    ? job.config.thinkings
    : unique(cells.map((cell) => cell.thinking));
  const efforts = (job.config.efforts?.length
    ? job.config.efforts
    : unique(cells.filter((cell) => cell.thinking).map((cell) => cell.effort))
  ).map((effort) => effort || "default");
  const temperatures = job.config.temperatures?.length
    ? job.config.temperatures
    : unique(cells.map((cell) => cell.temperature));
  const maxTokens = Number(job.config.maxTokens) > 0 ? Number(job.config.maxTokens) : 8192;
  const effort = thinkings.includes(true) ? (efforts.join("/") || "default") : "0";
  return `${thinkingText(thinkings.length ? thinkings : [true])} · ${effort} · ${temperatures.join("/") || "0"} · ${maxTokens.toLocaleString()}`;
}
