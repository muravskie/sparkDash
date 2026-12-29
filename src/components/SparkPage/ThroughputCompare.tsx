import { formatTokDelta, tokDelta, type ThroughputCompareRow } from "./throughputCompare";

export function compareBarPct(n: number | null | undefined, max: number): number {
  if (n == null || !(n > 0) || !(max > 0)) return 0;
  return Math.max(2, Math.round((n / max) * 100));
}

export function RateDelta({ mine, other }: { mine: number | null; other: number | null | undefined }) {
  if (other === undefined) return null;
  const d = tokDelta(mine, other);
  const tone = d != null && d > 0 ? " is-up" : d != null && d < 0 ? " is-down" : "";
  return <span className={`bench-result-row__delta${tone}`}>{formatTokDelta(d)}</span>;
}

/** Yellow bar for this run, blue bar under it for the compared run. */
export function ResultBars({ mine, other, max }: { mine: number | null; other?: number | null; max: number }) {
  return (
    <div className="bench-result-row__bars" aria-hidden>
      <div className="bench-result-row__bar">
        <i style={{ width: `${compareBarPct(mine, max)}%` }} />
      </div>
      {other !== undefined ? (
        <div className="bench-result-row__bar bench-result-row__bar--other">
          <i style={{ width: `${compareBarPct(other, max)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Comparison header. The other run is drawn on the result rows themselves:
 * a blue bar under the yellow one, with the delta above the rate.
 */
export function ThroughputCompare({
  reason,
  notes = [],
  rows,
  thisLabel,
  otherLabel,
  onClear,
}: {
  reason: string | null;
  /** Setting differences. The comparison still shows, marked in the header. */
  notes?: string[];
  rows: ThroughputCompareRow[];
  primaryLabel: string;
  /** Null hides the stream columns (prefill has one rate per size). */
  secondaryLabel: string | null;
  thisLabel: string;
  otherLabel: string;
  onClear: () => void;
}) {
  const difference = notes.join("\n");
  return (
    <div className="bench-compare" aria-label="Run comparison">
      <div className="bench-compare__head">
        <span className="eyebrow">
          Compare
          {notes.length > 0 ? (
            <abbr className="bench-compare__star" title={difference}>*</abbr>
          ) : null}
        </span>
        <button type="button" className="btn btn--sm btn--ghost" onClick={onClear}>
          Clear
        </button>
      </div>
      <p className="bench-sheet__hint">
        Yellow is this run ({thisLabel}). Blue underneath is {otherLabel}. The number above a rate is this run minus the other.
      </p>
      {notes.length > 0 ? <p className="bench-compare__notes">{notes.join(" · ")}</p> : null}
      {reason ? (
        <p className="bench-sheet__hint" role="status">
          {reason}
        </p>
      ) : null}
      {!reason && rows.length === 0 ? <p className="bench-sheet__hint">No shared levels to score.</p> : null}
    </div>
  );
}
