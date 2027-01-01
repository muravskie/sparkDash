import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "../../../styles/benchpages.css";
import type { HistoryRow } from "./historyRows";
import { useTranslation } from "react-i18next";
import { setBenchArchived, useBenchArchive, visibleArchived, type BenchArchiveKind } from "./benchArchive";

/** Two-column page body: run configuration on the left, progress / results / history on the right. */
export function PageLayout({
  config,
  runBar,
  stacked = false,
  collapsible = false,
  children,
}: {
  config: ReactNode;
  runBar?: ReactNode;
  /** Configuration on top, full width, with the results below (instead of a side column). */
  stacked?: boolean;
  /** Collapse the configuration to a pill in the page header. Starts expanded. */
  collapsible?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation("benchmarks");
  const [open, setOpen] = useState(true);
  const [headerTools, setHeaderTools] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!collapsible) return;
    setHeaderTools(document.querySelector<HTMLElement>(".bench-page .page-head__tools"));
  }, [collapsible]);
  const pill = collapsible ? (
    <button type="button" className="bp-config__pill" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      {t("pageParts.configuration")}
    </button>
  ) : null;
  return (
    <div className={`bp-grid${stacked ? " bp-grid--stacked" : ""}${collapsible && !open ? " bp-grid--config-shut" : ""}`}>
      {pill && headerTools ? createPortal(pill, headerTools) : null}
      {open || !collapsible ? (
        <section className="panel bp-config" aria-label={t("pageParts.runConfiguration")}>
          {pill && !headerTools ? pill : <div className="eyebrow">{t("pageParts.configuration")}</div>}
          {config}
          {runBar ? <div className="bp-runbar">{runBar}</div> : null}
        </section>
      ) : null}
      <div className="bp-main">{children}</div>
    </div>
  );
}

/** A titled card on the right-hand column. */
export function PageCard({
  title,
  tools,
  children,
}: {
  title: string;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel bp-card">
      <div className="bp-card__head">
        <span className="eyebrow">{title}</span>
        {tools ? <div className="bp-card__tools">{tools}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function PageEmpty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel bp-empty">
      <strong>{title}</strong>
      <p>{children}</p>
    </section>
  );
}

/** Checkbox on a table heading line. Archived rows stay hidden until this is on. */
export function ShowArchivedCheck({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  const { t } = useTranslation("benchmarks");
  return (
    <label className="bp-show-archived">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>{t("history.showArchived")}</span>
    </label>
  );
}

const STATUS_TONE: Record<HistoryRow["status"], string> = {
  running: "tag--info",
  completed: "tag--good",
  failed: "tag--bad",
  cancelled: "tag--warn",
};

function formatWhen(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Saved runs for this Spark + port, newest first. `View` reopens a run in the results card. */
export function HistoryTable({
  rows,
  activeId,
  labelHeader,
  onView,
  onCompare,
  compareId,
  onDelete,
  busy,
  archiveKind,
  showArchived = false,
  modeHeader,
  codeHeader,
  proseHeader,
  structuredHeader,
}: {
  rows: readonly HistoryRow[];
  activeId: string | null;
  labelHeader: string;
  onView: (id: string) => void;
  /** Pick a run to compare the open one against. */
  onCompare?: (id: string) => void;
  compareId?: string;
  /** Quality only: remove one saved run. A run in flight offers no delete. */
  onDelete?: (id: string) => void;
  /** A run is in flight, so opening another would replace its live view. */
  busy: boolean;
  archiveKind: BenchArchiveKind;
  showArchived?: boolean;
  modeHeader?: string;
  codeHeader?: string;
  proseHeader?: string;
  structuredHeader?: string;
}) {
  const { t } = useTranslation("benchmarks");
  const archived = useBenchArchive(archiveKind);
  const visible = visibleArchived(rows, archived, (row) => row.id, showArchived);
  return (
    <div className="bp-table-wrap">
      {visible.length === 0 ? <p className="bench-sheet__hint">{t("history.archivedHidden")}</p> : null}
      <table className="bp-table">
        <thead>
          <tr>
            <th>{t("history.date")}</th>
            <th>{labelHeader}</th>
            <th className="bp-model">{t("history.model")}</th>
            {modeHeader ? <th>{modeHeader}</th> : null}
            {codeHeader && proseHeader ? (
              <>
                <th className="bp-num">{codeHeader}</th>
                <th className="bp-num">{proseHeader}</th>
                {structuredHeader ? <th className="bp-num">{structuredHeader}</th> : null}
              </>
            ) : (
              <th className="bp-num">{t("history.result")}</th>
            )}
            <th className="bp-archive">{t("history.archive")}</th>
            <th aria-label={t("history.actions")} />
          </tr>
        </thead>
        <tbody>
          {visible.map((r) => (
            <tr key={r.id} className={r.id === activeId ? "is-active" : undefined}>
              <td className="bp-nowrap">
                {formatWhen(r.startedAt)}
                {r.status !== "completed" ? (
                  <span className={`tag ${STATUS_TONE[r.status]} bp-status`}>{r.status}</span>
                ) : null}
              </td>
              <td className="bp-clip">{r.label}</td>
              <td className="bp-clip bp-model mono" title={r.model ?? undefined}>
                {r.model ?? "—"}
                {r.port != null ? <small> :{r.port}</small> : null}
              </td>
              {modeHeader ? <td className="bp-nowrap">{r.mode ?? "—"}</td> : null}
              {codeHeader && proseHeader ? (
                <>
                  <td className="bp-num">
                    <strong>{r.code ?? "—"}</strong>
                    {r.detail ? <small>{r.detail}</small> : null}
                  </td>
                  <td className="bp-num">
                    <strong>{r.prose ?? "—"}</strong>
                  </td>
                  {structuredHeader ? (
                    <td className="bp-num">
                      <strong>{r.structured ?? "—"}</strong>
                    </td>
                  ) : null}
                </>
              ) : (
                <td className="bp-num">
                  <strong>{r.headline}</strong>
                  {r.detail ? <small>{r.detail}</small> : null}
                </td>
              )}
              <td className="bp-archive">
                <input
                  type="checkbox"
                  checked={archived.has(r.id)}
                  aria-label={t("history.archiveRun")}
                  onChange={(event) => setBenchArchived(archiveKind, r.id, event.target.checked)}
                />
              </td>
              <td className="bp-row-actions">
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={busy || r.id === activeId}
                  onClick={() => onView(r.id)}
                >
                  {r.id === activeId ? t("history.open") : t("history.view")}
                </button>
                {onCompare && r.id !== activeId ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    disabled={busy || r.id === compareId}
                    onClick={() => onCompare(r.id)}
                  >
                  {r.id === compareId ? t("history.compared") : t("history.compare")}
                  </button>
                ) : null}
                {onDelete && r.status !== "running" ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    onClick={() => onDelete(r.id)}
                    title={t("history.deleteTitle")}
                  >
                    {t("history.delete")}
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
