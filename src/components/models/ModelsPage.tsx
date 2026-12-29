import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SparkSnapshot } from "../../api/types";
import { SparkChips } from "../bench/SparkChips";
import { useBenchSpark } from "../bench/useBenchSpark";
import { acknowledgeOperation, fetchModelLogs, fetchModels, postModelAction, type ControllerEvent, type ControllerModel, type ModelsBoard } from "./api";
import "../../styles/models.css";

function isExternal(model: ControllerModel): boolean {
  return !model.registered || model.ownership === "external" || model.ownership === "external-monitor";
}

type LogMode = "idle" | "follow" | "paused" | "stopped";

/**
 * A docker tail overlaps the lines already on screen. Return only the new suffix so the
 * visible list is extended, not replaced. No overlap means the log was replaced outright.
 */
export function mergeContainerLog(previous: string, next: string): { mode: "same" | "append" | "replace"; text: string } {
  if (!next) return { mode: "same", text: "" };
  if (!previous) return { mode: "replace", text: next };
  if (next === previous) return { mode: "same", text: "" };
  if (next.startsWith(previous)) return { mode: "append", text: next.slice(previous.length) };

  const prev = logLines(previous);
  const incoming = logLines(next);
  const max = Math.min(prev.lines.length, incoming.lines.length);
  for (let count = max; count >= 1; count -= 1) {
    let matched = true;
    let grown = "";
    for (let i = 0; i < count; i += 1) {
      const fromPrev = prev.lines[prev.lines.length - count + i];
      const fromNext = incoming.lines[i];
      if (fromPrev === fromNext) continue;
      const last = i === count - 1 && fromPrev.length > 0 && fromNext.startsWith(fromPrev);
      if (!last) {
        matched = false;
        break;
      }
      grown = fromNext.slice(fromPrev.length);
    }
    if (!matched) continue;
    const rest = incoming.lines.slice(count);
    let text = grown;
    if (rest.length) {
      const restText = `${rest.join("\n")}${incoming.trailingNewline ? "\n" : ""}`;
      text += text || !previous.endsWith("\n") ? `\n${restText}` : restText;
    }
    return text ? { mode: "append", text } : { mode: "same", text: "" };
  }
  return { mode: "replace", text: next };
}

function logLines(text: string): { lines: string[]; trailingNewline: boolean } {
  const trailingNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (trailingNewline) lines.pop();
  return { lines, trailingNewline };
}

function ModelsBoardView({ spark, onEvents, traceOpen, onTrace }: { spark: SparkSnapshot; onEvents: (events: ControllerEvent[]) => void; traceOpen: boolean; onTrace: (open: boolean) => void }) {
  const [board, setBoard] = useState<ModelsBoard | null>(null);
  const [error, setError] = useState("");
  const [proposed, setProposed] = useState<{ model: ControllerModel; action: "activate" | "deactivate" } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [logModel, setLogModel] = useState<string | null>(null);
  const [logText, setLogText] = useState("");
  const [logMode, setLogMode] = useState<LogMode>("idle");
  const [logError, setLogError] = useState("");
  const logBox = useRef<HTMLPreElement>(null);
  const logTextRef = useRef("");
  const logModeRef = useRef<LogMode>("idle");
  const pendingScroll = useRef<number | "end" | null>(null);
  logModeRef.current = logMode;

  const load = useCallback(async () => {
    try {
      const next = await fetchModels(spark.id);
      setBoard(next);
      onEvents(next.events);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [spark.id, onEvents]);

  const pullLogs = useCallback(async (modelId: string) => {
    try {
      const body = await fetchModelLogs(spark.id, modelId);
      const box = logBox.current;
      const atBottom = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 48;
      const merged = mergeContainerLog(logTextRef.current, body.logs);
      setLogError("");
      if (merged.mode === "same") return;
      const next = merged.mode === "append" ? logTextRef.current + merged.text : merged.text;
      logTextRef.current = next;
      pendingScroll.current = logModeRef.current === "follow" && atBottom ? "end" : (box ? box.scrollTop : 0);
      setLogText(next);
    } catch (err) {
      setLogError(err instanceof Error ? err.message : String(err));
    }
  }, [spark.id]);

  useEffect(() => {
    if (!traceOpen || logMode !== "idle" || !board) return;
    const live = board.models.filter((model) => model.runtime === "running" && model.registered && !isExternal(model));
    const running = live.find((model) => model.health.status === "healthy") ?? live[0];
    if (!running) return;
    setLogModel(running.id);
    setLogMode("follow");
  }, [traceOpen, logMode, board]);

  useEffect(() => {
    if (logMode !== "follow" || !logModel) return;
    let stop = false;
    const tick = () => {
      if (!stop) void pullLogs(logModel);
    };
    tick();
    const timer = window.setInterval(tick, 2000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [logMode, logModel, pullLogs]);

  useLayoutEffect(() => {
    const box = logBox.current;
    const pending = pendingScroll.current;
    if (!box || pending == null) return;
    pendingScroll.current = null;
    box.scrollTop = pending === "end" ? box.scrollHeight : pending;
  }, [logText]);

  useEffect(() => {
    let stop = false;
    let timer = 0;
    const tick = async () => {
      if (!stop) await load();
      if (!stop) timer = window.setTimeout(() => void tick(), 3000);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [load]);

  async function confirm() {
    if (!proposed || submitting || board?.active) return;
    const { model, action } = proposed;
    if (action === "activate") {
      setLogModel(model.id);
      logTextRef.current = "";
      pendingScroll.current = "end";
      setLogText("");
      setLogError("");
      setLogMode("follow");
      onTrace(true);
    }
    setSubmitting(true);
    setError("");
    try {
      await postModelAction(spark.id, model.id, action);
      setProposed(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function acknowledge(id: string) {
    setError("");
    try {
      await acknowledgeOperation(spark.id, id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!board) {
    return <p className="mdls-note">{error || "Reading the model controller…"}</p>;
  }
  if (!board.configured) {
    return (
      <section className="panel mdls-empty">
        <h2>No model controller</h2>
        <p>
          {spark.name} has no model controller this dashboard can reach. This page does not start or stop models.
        </p>
      </section>
    );
  }

  const active = board.active;
  return (
    <div className="mdls-stack">
      <div className="mdls-above">
      {error ? <p className="mdls-error" role="alert">{error}</p> : null}
      {board.error ? <p className="mdls-error" role="alert">{board.error}</p> : null}
      <section className="panel">
        <header className="mdls-head">
          <h2>Model registry and monitors</h2>
          <span>{board.models.length} observed</span>
        </header>
        <div className="mdls-scroll">
          <table className="mdls-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Endpoint</th>
                <th>Roles</th>
                <th>Engine</th>
                <th>Ownership</th>
                <th>Runtime</th>
                <th>Health</th>
                <th>Lifecycle</th>
              </tr>
            </thead>
            <tbody>
              {board.models.map((model) => {
                const external = isExternal(model);
                const blocked = !board.available || Boolean(active) || submitting || external;
                return (
                  <tr key={model.id}>
                    <td>
                      <strong>{model.name}</strong>
                      <span className="mdls-detail">{model.registered ? "Controller registry" : "Explicit external monitor"}</span>
                    </td>
                    <td className="mono">{model.endpoint || "No endpoint"}</td>
                    <td>{model.roles.length ? model.roles.join(", ") : "No roles"}</td>
                    <td>{model.engine || "Unconfigured"}</td>
                    <td>{model.ownership || "None observed"}</td>
                    <td>{model.runtime}</td>
                    <td>
                      <span className={`mdls-health mdls-health--${model.health.status}`} title={model.health.reason || undefined}>
                        {model.health.label}
                      </span>
                    </td>
                    <td>
                      {external ? (
                        <span className="mdls-detail">External · monitoring only</span>
                      ) : (
                        <div className="mdls-actions">
                          <button
                            type="button"
                            disabled={blocked || model.enabled === false || model.runtime === "running"}
                            onClick={() => {
                              setProposed({ model, action: "activate" });
                              setError("");
                            }}
                          >
                            Activate
                          </button>
                          <button
                            type="button"
                            disabled={blocked || model.ownership !== "managed" || model.runtime !== "running"}
                            onClick={() => {
                              setProposed({ model, action: "deactivate" });
                              setError("");
                            }}
                          >
                            Deactivate
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {proposed ? (
        <section className="panel" aria-label="Confirm model action">
          <h2>{proposed.action === "activate" ? "Activate" : "Deactivate"} {proposed.model.name}?</h2>
          <p>
            {proposed.action === "activate"
              ? "The controller will activate this model and stop any conflicting managed workloads. External ownership conflicts will be reported."
              : "The controller will stop this managed workload."}
          </p>
          <div className="mdls-actions">
            <button type="button" onClick={() => void confirm()} disabled={submitting || Boolean(active)}>
              {submitting ? "Submitting…" : `Confirm ${proposed.action}`}
            </button>
            <button type="button" onClick={() => setProposed(null)} disabled={submitting}>Cancel</button>
          </div>
        </section>
      ) : null}
      {board.operations.length ? (
        <section className="panel">
          <header className="mdls-head"><h2>Dashboard operations</h2></header>
          {board.operations.slice(0, 10).map((operation) => (
            <div key={operation.id} className="mdls-op">
              <strong>{operation.action} · {operation.model_id}</strong>
              <span className={operation.state === "failed" || operation.state === "unknown" ? "mdls-error" : undefined}>
                {operation.state === "working" ? "Controller working…" : operation.state}
                {stampAfter(operation.finished_at || operation.started_at)}
              </span>
              {operation.error ? <p className="mdls-error">{operation.error}</p> : null}
              {operation.state === "unknown" && !operation.acknowledged ? (
                <>
                  <p className="mdls-detail">Review the current model status before acknowledging this unresolved result.</p>
                  <button type="button" onClick={() => void acknowledge(operation.id)}>Acknowledge after review</button>
                </>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      </div>
      {traceOpen ? (
        <section className="panel mdls-trace" aria-label="Container output">
          <div className="mdls-log">
            <div className="mdls-log__bar">
              <strong>Container output{logModel ? ` · ${logModel}` : ""}</strong>
              <div className="mdls-actions">
                <button type="button" aria-pressed={logMode === "paused"} disabled={!logModel || logMode === "idle" || logMode === "stopped"} onClick={() => setLogMode((mode) => mode === "paused" ? "follow" : "paused")}>
                  {logMode === "paused" ? "Resume" : "Pause"}
                </button>
                <button type="button" disabled={logMode !== "follow" && logMode !== "paused"} onClick={() => setLogMode("stopped")}>Stop</button>
                <button type="button" disabled={!logModel} onClick={() => { if (logModel) void pullLogs(logModel); }}>Refresh</button>
              </div>
            </div>
            {logError ? <p className="mdls-error">{logError}</p> : null}
            <pre ref={logBox} className="mdls-log__out mono">{logText || (logModel ? (logMode === "follow" ? "Waiting for the start script…" : "No container output") : "Activate a model to follow its container output.")}</pre>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function stampAfter(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  const shown = Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso;
  return ` · ${shown}`;
}

/** Controller lifecycle for the Spark selected on the benchmark pages. */
export function ModelsPage({ sparks }: { sparks: readonly SparkSnapshot[] }) {
  const { spark, select, eligible } = useBenchSpark(sparks);
  const [events, setEvents] = useState<ControllerEvent[]>([]);
  const [activityOpen, setActivityOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const pageRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page || !traceOpen) return;
    const fit = () => {
      const top = page.getBoundingClientRect().top;
      const tab = document.querySelector(".tabbar");
      const tabBox = tab?.getBoundingClientRect();
      const tabHeight = tabBox && tabBox.height > 0 && getComputedStyle(tab!).display !== "none" ? tabBox.height : 0;
      page.style.setProperty("--mdls-top", `${Math.max(0, top)}px`);
      page.style.setProperty("--mdls-bottom", `${tabHeight + 16}px`);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      page.style.removeProperty("--mdls-top");
      page.style.removeProperty("--mdls-bottom");
    };
  }, [traceOpen]);
  return (
    <div ref={pageRef} className={`mdls${traceOpen ? " mdls--trace" : ""}`}>
      <header className="page-head">
        <div>
          <h1>Models</h1>
          <p className="page-head__sub">
            Activate and deactivate models through the controller on the selected Spark. External workloads are monitored only.
          </p>
        </div>
      </header>
      <div className="mdls-sparkline">
        <SparkChips sparks={eligible} activeId={spark?.id ?? null} onSelect={select} ariaLabel="Spark" />
        <div className="mdls-activity">
          <div className="mdls-pills">
            <button
              type="button"
              className={`mdls-pill${traceOpen ? " is-on" : ""}`}
              aria-expanded={traceOpen}
              onClick={() => setTraceOpen((open) => !open)}
            >
              Container output
            </button>
            <button
              type="button"
              className={`mdls-pill${activityOpen ? " is-on" : ""}`}
              aria-expanded={activityOpen}
              onClick={() => setActivityOpen((open) => !open)}
            >
              Controller activity
            </button>
          </div>
          {activityOpen ? (
            <div className="mdls-activity__panel">
              {events.length ? events.slice(-8).reverse().map((event, index) => (
                <div key={`${event.transaction_id || "event"}-${index}`} className="mdls-op">
                  <strong>{event.model_id || "Unknown model"} · {event.operation || "unknown"}</strong>
                  <span>
                    {event.phase || "unknown phase"}
                    {stampAfter(event.timestamp)}
                  </span>
                </div>
              )) : <p className="mdls-detail">No controller activity</p>}
            </div>
          ) : null}
        </div>
      </div>
      {spark ? <ModelsBoardView key={spark.id} spark={spark} onEvents={setEvents} traceOpen={traceOpen} onTrace={setTraceOpen} /> : <p className="mdls-note">No Spark registered.</p>}
    </div>
  );
}
