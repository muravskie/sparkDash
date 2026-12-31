import { useSyncExternalStore } from "react";

const STORAGE_KEY = "sparkdash.bench.archived";

export type BenchArchiveKind = "campaign" | "decode" | "rigmark" | "prefill" | "quality" | "toolEval";

const KINDS: readonly BenchArchiveKind[] = ["campaign", "decode", "rigmark", "prefill", "quality", "toolEval"];

type ArchiveMap = Record<BenchArchiveKind, string[]>;

function emptyMap(): ArchiveMap {
  return { campaign: [], decode: [], rigmark: [], prefill: [], quality: [], toolEval: [] };
}

function load(): ArchiveMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyMap();
    const parsed = JSON.parse(raw) as Partial<Record<BenchArchiveKind, unknown>>;
    const next = emptyMap();
    for (const kind of KINDS) {
      const ids = parsed[kind];
      if (Array.isArray(ids)) next[kind] = ids.filter((id): id is string => typeof id === "string" && id.length > 0);
    }
    return next;
  } catch {
    return emptyMap();
  }
}

let archived = load();
const listeners = new Set<() => void>();

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(archived));
  } catch {
    /* private mode */
  }
}

function emit() {
  for (const listener of listeners) listener();
}

export function archivedIds(kind: BenchArchiveKind): ReadonlySet<string> {
  return new Set(archived[kind]);
}

export function isBenchArchived(kind: BenchArchiveKind, id: string): boolean {
  return archived[kind].includes(id);
}

export function setBenchArchived(kind: BenchArchiveKind, id: string, value: boolean) {
  const has = archived[kind].includes(id);
  if (value === has) return;
  archived = {
    ...archived,
    [kind]: value ? [...archived[kind], id] : archived[kind].filter((item) => item !== id),
  };
  save();
  emit();
}

export function subscribeBenchArchive(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Drop every archived id. Tests use this so one case does not leak into the next. */
export function resetBenchArchive() {
  archived = emptyMap();
  save();
  emit();
}

export function useBenchArchive(kind: BenchArchiveKind): ReadonlySet<string> {
  const snapshot = useSyncExternalStore(subscribeBenchArchive, () => archived, () => archived);
  return new Set(snapshot[kind]);
}

/** Hide archived rows unless Show Archived is on. */
export function visibleArchived<T>(rows: readonly T[], ids: ReadonlySet<string>, idOf: (row: T) => string, showArchived: boolean): T[] {
  if (showArchived) return [...rows];
  return rows.filter((row) => !ids.has(idOf(row)));
}
