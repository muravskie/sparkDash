import crypto from "crypto";
import { StringDecoder } from "node:string_decoder";
import { defaultSpawn, LineSplitter } from "../llmlaunch/LauncherManager.js";
import { engineLabel } from "../../src/shared/llmBackends.js";
import { openSshLlmTunnel } from "../collectors/llmTunnel.js";
import {
  exitToken,
  buildAttachProgram,
  buildCheckProgram,
  buildDeleteRunProgram,
  buildEnsureUiProgram,
  buildInstallProgram,
  buildOnceProgram,
  buildReadResultProgram,
  buildRunProgram,
  buildStatusProgram,
  buildUpdateCheckProgram,
  buildStopProgram,
  parseUiReady,
  secretsPayload,
} from "./commands.js";

export const MAX_LINES = 5000;
export const MAX_EVENTS = 5000;
const RUN_WATCH_MAX_MS = 12 * 60 * 60 * 1000;
const INSTALL_MAX_MS = 20 * 60 * 1000;
const ONCE_TIMEOUT_MS = 120_000;
const KILL_GRACE_MS = 3000;
const MAX_ONCE_BYTES = 40 * 1024 * 1024;
const MAX_LINE_CHARS = 64 * 1024;
const newNonce = () => crypto.randomBytes(9).toString("hex");
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Fold one JSONL progress event from the tool into the live progress summary. Pure. */
export function reduceProgress(prev, ev) {
  const p = prev ? { ...prev, counts: { ...prev.counts }, scenarios: prev.scenarios.slice() } : emptyProgress();
  if (!ev || typeof ev !== "object") return p;
  switch (ev.event) {
    case "server_discovered":
      p.server = { baseUrl: ev.base_url ?? null, backend: ev.backend ?? null };
      p.phase = "connecting";
      break;
    case "model_auto_selected":
      p.model = ev.model ?? null;
      break;
    case "scenario_start":
      p.phase = "running";
      p.total = Number.isFinite(ev.total) ? ev.total : p.total;
      p.index = Number.isFinite(ev.index) ? ev.index : p.index;
      p.current = { id: ev.scenario_id ?? null, title: ev.title ?? null, category: ev.category ?? null };
      break;
    case "scenario_result": {
      p.phase = "running";
      p.total = Number.isFinite(ev.total) ? ev.total : p.total;
      const status = typeof ev.status === "string" ? ev.status : "other";
      const key = status === "pass" || status === "partial" || status === "fail" ? status : "other";
      p.counts[key] += 1;
      p.points += Number.isFinite(ev.points) ? ev.points : 0;
      p.done += 1;
      p.scenarios.push({
        id: ev.scenario_id ?? null,
        title: p.current?.id === ev.scenario_id ? p.current.title : null,
        category: p.current?.id === ev.scenario_id ? p.current.category : null,
        status,
        points: Number.isFinite(ev.points) ? ev.points : null,
        durationSeconds: Number.isFinite(ev.duration_seconds) ? ev.duration_seconds : null,
      });
      if (p.scenarios.length > 400) p.scenarios.splice(0, p.scenarios.length - 400);
      break;
    }
    case "benchmark_complete":
      p.phase = "done";
      p.finalScore = Number.isFinite(ev.final_score) ? ev.final_score : p.finalScore;
      p.current = null;
      break;
    case "error":
      p.phase = "error";
      p.error = { code: ev.error ?? "error", message: ev.message ?? null };
      break;
    default:
      break;
  }
  return p;
}

export function emptyProgress() {
  return {
    phase: "starting",
    server: null,
    model: null,
    total: null,
    index: 0,
    done: 0,
    current: null,
    counts: { pass: 0, partial: 0, fail: 0, other: 0 },
    points: 0,
    scenarios: [],
    finalScore: null,
    error: null,
  };
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Engine name and version from the tool's own metadata. Unknown stays unknown. */
export function engineFields(result) {
  const config = result?.config && typeof result.config === "object" ? result.config : {};
  const meta = result?.metadata && typeof result.metadata === "object" ? result.metadata : {};
  const backend = str(config.backend) || str(meta.backend);
  const version = str(meta.engine_version) || str(meta.engineVersion);
  const named = str(meta.engine_name) || str(meta.engineName);
  const identified = backend && backend !== "unknown" ? backend : null;
  return {
    backend,
    engineVersion: identified ? version : null,
    engine: engineLabel(identified, version) || named || engineLabel(backend, null),
  };
}

/**
 * A probe taken as the run finished fills in the version the tool did not record.
 * An unidentified backend is left unidentified: the probe is whatever is serving now.
 * @param {ReturnType<typeof engineFields> | null} summary
 * @param {{ backend?: string | null, engineVersion?: string | null, gitCommit?: string | null } | null} record
 */
export function applyProbedEngine(summary, record) {
  if (!summary || !record) return summary;
  if (!summary.backend || summary.backend === "unknown") return summary;
  const version = str(record.engineVersion) || str(record.gitCommit);
  if (!version) return summary;
  summary.engineVersion = version;
  summary.engine = engineLabel(summary.backend, version) || summary.engine;
  return summary;
}

/** Headline numbers from a result envelope, tolerant of fields the tool may add or omit. */
export function summarizeResult(result) {
  if (!result || typeof result !== "object") return null;
  const scores = result.scores && typeof result.scores === "object" ? result.scores : {};
  const results = Array.isArray(scores.scenario_results) ? scores.scenario_results : [];
  const counts = { pass: 0, partial: 0, fail: 0, other: 0 };
  for (const r of results) {
    const st = String(r?.status ?? r?.result ?? "").toLowerCase();
    counts[st === "pass" || st === "partial" || st === "fail" ? st : "other"] += 1;
  }
  const config = result.config && typeof result.config === "object" ? result.config : {};
  const engine = engineFields(result);
  return {
    finalScore: num(result.final_score) ?? num(scores.final_score),
    rating: typeof result.rating === "string" ? result.rating : null,
    deployability: num(result.deployability),
    responsiveness: num(result.responsiveness),
    totalScenarios: num(result.total_scenarios) ?? (results.length || null),
    safetyWarnings: Array.isArray(result.safety_warnings) ? result.safety_warnings.length : 0,
    toolRunId: typeof result.run_id === "string" ? result.run_id : null,
    model: typeof config.model === "string" ? config.model : null,
    backend: engine.backend,
    engine: engine.engine,
    engineVersion: engine.engineVersion,
    counts: results.length ? counts : null,
    toolVersion: typeof result.tool_eval_bench_version === "string" ? result.tool_eval_bench_version : null,
  };
}

/**
 * Runs `tool-eval-bench` on a Spark and keeps the dashboard's view of it: one live job per
 * Spark (a benchmark run, a re-attach, or an install), progress derived from the tool's
 * JSONL events, and the run index + cached results in the store.
 */
export class ToolEvalManager {
  constructor({ store, spawnProcess = defaultSpawn, onEvent = () => {}, now = Date.now, describeEngine = null, openTunnel = openSshLlmTunnel }) {
    this.store = store;
    this.spawnProcess = spawnProcess;
    this.onEvent = onEvent;
    this.now = now;
    this.openTunnel = openTunnel;
    /** @type {((spark: object, run: object) => Promise<object | null>) | null} */
    this.describeEngine = typeof describeEngine === "function" ? describeEngine : null;
    /** @type {Map<string, object>} sparkId -> latest job */
    this.jobs = new Map();
    /** @type {Map<string, Promise<any>>} in-flight Spark calls (status, result capture) */
    this._inflight = new Map();
    /** @type {Map<string, { remotePort: number, host: string, port: number, close: () => void }>} */
    this.uiTunnels = new Map();
    /** @type {Map<string, { ok: true, host: string, port: number, token: string }>} */
    this.uiReady = new Map();
  }

  summary(job) {
    return {
      id: job.id,
      sparkId: job.sparkId,
      kind: job.kind,
      type: job.type,
      status: job.status,
      exitCode: job.exitCode,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      error: job.error,
    };
  }

  activeJob(sparkId) {
    const j = this.jobs.get(sparkId);
    return j && j.status === "running" ? j : null;
  }

  latestJob(sparkId) {
    return this.jobs.get(sparkId) ?? null;
  }

  /**
   * Run a short program to completion and collect its output (probe, dry-run, status, ...).
   * `nonce`: the per-run marker nonce the program prints its exit code with (last marker line wins).
   * `stdoutOnly`: ignore stderr (ssh noise) so the output is exactly what the program printed.
   */
  runOnce(spark, cmd, { stdin = null, timeoutMs = ONCE_TIMEOUT_MS, nonce = "", stdoutOnly = false } = {}) {
    return new Promise((resolve) => {
      let child;
      try {
        child = this.spawnProcess(spark, cmd, { stdin: stdin != null });
      } catch (err) {
        resolve({ ok: false, code: null, output: "", error: err instanceof Error ? err.message : String(err) });
        return;
      }
      let out = "";
      let size = 0;
      let timedOut = false;
      let overflow = false;
      const mk = (collect) => {
        const dec = new StringDecoder("utf8");
        return (b) => {
          if (!collect || overflow) return;
          size += b.length;
          if (size > MAX_ONCE_BYTES) {
            overflow = true;
            this._killGroup(child);
            return;
          }
          out += dec.write(b);
        };
      };
      child.stdout?.on("data", mk(true));
      child.stderr?.on("data", mk(!stdoutOnly));
      const timer = setTimeout(() => {
        timedOut = true;
        this._killGroup(child);
      }, timeoutMs);
      timer.unref?.();
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ ok: false, code: null, output: out, error: err.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        let exit = code;
        let output = out;
        if (nonce) {
          const token = exitToken(nonce);
          const re = new RegExp(`(?:^|\\n)${escapeRe(token)}(-?\\d+)[ \\t]*(?=\\n|$)`, "g");
          let m;
          let last = null;
          while ((m = re.exec(out))) last = m;
          if (last) {
            exit = Number.parseInt(last[1], 10);
            output = out.slice(0, last.index);
          }
        }
        resolve({
          ok: !timedOut && !overflow && exit === 0,
          code: exit,
          output: output.trimEnd(),
          error: overflow ? "The output was too large to read" : timedOut ? "The Spark did not answer in time" : null,
          overflow,
        });
      });
      if (stdin != null && child.stdin) {
        child.stdin.on("error", () => {});
        child.stdin.end(stdin);
      }
    });
  }

  /** Is the tool installed on this Spark? */
  status(spark) {
    return this._once(`status:${spark.id}`, () => this._status(spark));
  }

  /** Share one in-flight Spark call between concurrent callers with the same key. */
  _once(key, fn) {
    const hit = this._inflight.get(key);
    if (hit) return hit;
    const p = Promise.resolve()
      .then(fn)
      .finally(() => this._inflight.delete(key));
    this._inflight.set(key, p);
    return p;
  }

  async _status(spark) {
    const res = await this.runOnce(spark, buildStatusProgram(), { timeoutMs: 40_000, stdoutOnly: true });
    const kv = {};
    for (const line of res.output.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim();
    }
    return {
      reachable: res.ok || Boolean(kv.UV !== undefined || kv.BIN !== undefined),
      installed: Boolean(kv.BIN),
      path: kv.BIN || null,
      version: kv.VERSION || null,
      commit: /^[0-9a-f]{7,40}$/i.test(kv.COMMIT ?? "") ? kv.COMMIT.toLowerCase() : null,
      uv: kv.UV || null,
      python: kv.PYTHON || null,
      pythonVersion: kv.PYTHON_VERSION || null,
      workDir: kv.WORKDIR || null,
      error: res.error,
    };
  }

  /** Is a newer commit of the tool on GitHub than the installed one? Asked from the Spark, so it needs no internet here. */
  checkUpdate(spark) {
    return this._once(`update:${spark.id}`, () => this._checkUpdate(spark));
  }

  async _checkUpdate(spark) {
    const status = await this.status(spark);
    if (!status.installed) return { installed: false, error: null };
    const m = /\+g([0-9a-f]{7,40})/i.exec(status.version ?? "");
    const fullInstalled = status.commit || (m ? m[1].toLowerCase() : null);
    const installedCommit = fullInstalled ? fullInstalled.slice(0, 9) : null;
    const res = await this.runOnce(spark, buildUpdateCheckProgram(), { timeoutMs: 40_000, stdoutOnly: true });
    const kv = {};
    for (const line of res.output.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim();
    }
    const latest = /^[0-9a-f]{40}$/i.test(kv.LATEST ?? "") ? kv.LATEST.toLowerCase() : null;
    if (!latest) {
      return { installed: true, installedCommit, latestCommit: null, latestDate: null, upToDate: null, error: kv.ERROR || res.error || "GitHub did not answer from the Spark." };
    }
    return {
      installed: true,
      installedCommit,
      latestCommit: latest,
      latestDate: kv.LATEST_DATE || null,
      // Prefer PEP 610 direct_url.json commit_id, falling back to +g<sha> on version.
      // Compared with the pinned v3.2.0 commit, not floating HEAD.
      upToDate: fullInstalled ? (latest.startsWith(fullInstalled) || fullInstalled.startsWith(latest)) : null,
      error: null,
    };
  }

  /**
   * Make sure the workbench is listening in the tool's work directory, and return a loopback
   * address on this machine (an SSH tunnel when the Spark is remote).
   * @returns {Promise<{ ok: true, host: string, port: number, token: string } | { ok: false, error: string }>}
   */
  ensureUi(spark, { fresh = false } = {}) {
    if (fresh) this.uiReady.delete(spark.id);
    const cached = this.uiReady.get(spark.id);
    if (cached) return Promise.resolve(cached);
    return this._once(`ui:${spark.id}`, async () => {
      const result = await this._ensureUi(spark);
      if (result.ok) this.uiReady.set(spark.id, result);
      return result;
    });
  }

  async _ensureUi(spark) {
    const res = await this.runOnce(spark, buildEnsureUiProgram(), { timeoutMs: 40_000, stdoutOnly: true });
    const ready = parseUiReady(res.output);
    if (!res.ok || !ready.ok) return { ok: false, error: ready.error || res.error || "The Tool Eval Bench UI did not start" };
    try {
      const endpoint = await this._uiEndpoint(spark, ready.port);
      return { ok: true, host: endpoint.host, port: endpoint.port, token: ready.token };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Could not reach the Tool Eval Bench UI" };
    }
  }

  async _uiEndpoint(spark, remotePort) {
    if (spark.isLocal) return { host: "127.0.0.1", port: remotePort, remotePort, close() {} };
    const existing = this.uiTunnels.get(spark.id);
    if (existing && existing.remotePort === remotePort) return existing;
    existing?.close();
    const tunnel = await this.openTunnel(spark, remotePort);
    const rec = { host: tunnel.host, port: tunnel.port, remotePort, close: tunnel.close };
    this.uiTunnels.set(spark.id, rec);
    return rec;
  }

  /** `--probe` / `--dry-run` / any non-run tool call, synchronous. */
  async once(spark, { argvB64, secrets }) {
    const wantStdin = secrets != null;
    const nonce = newNonce();
    return this.runOnce(spark, buildOnceProgram({ argvB64, wantStdin, nonce }), {
      nonce,
      stdin: wantStdin ? secrets : null,
      timeoutMs: 100_000,
    });
  }

  _newJob(spark, { id, kind, type }) {
    return {
      id,
      sparkId: spark.id,
      kind,
      type: type ?? null,
      status: "running",
      exitCode: null,
      startedAt: this.now(),
      finishedAt: null,
      error: null,
      lines: [],
      lseq: 0,
      events: [],
      eseq: 0,
      progress: emptyProgress(),
      splitter: new LineSplitter(),
      src: "O",
      nonce: newNonce(),
      stdoutSeen: false,
      markerExit: null,
      cancelled: false,
      timedOut: false,
      stopRequested: false,
      child: null,
      timer: null,
    };
  }

  _feed(job, chunk) {
    for (const line of job.splitter.feed(chunk)) this._line(job, line);
    // A single unterminated line must not grow without bound.
    if (job.splitter.partial.length > MAX_LINE_CHARS) this._line(job, `${job.splitter.flush().slice(0, MAX_LINE_CHARS)} [line truncated]`);
  }

  _line(job, line) {
    const header = /^==> (.*) <==$/.exec(line);
    if (header) {
      job.src = header[1].endsWith("events.jsonl") ? "E" : "O";
      job.skipBlank = true;
      return;
    }
    if (job.skipBlank && line === "") {
      job.skipBlank = false;
      return;
    }
    job.skipBlank = false;
    // The marker carries a per-run nonce only the wrapper knows, so output from the tool (or a model)
    // cannot forge it; the last occurrence wins.
    const token = exitToken(job.nonce);
    const at = line.lastIndexOf(token);
    if (at >= 0) {
      const n = Number.parseInt(line.slice(at + token.length), 10);
      job.markerExit = Number.isFinite(n) ? n : -1;
      line = line.slice(0, at);
      if (!line) return;
    }
    if (job.kind !== "install" && job.src === "E" && line.startsWith("{")) {
      try {
        const ev = JSON.parse(line);
        job.eseq += 1;
        job.events.push({ seq: job.eseq, ...ev });
        if (job.events.length > MAX_EVENTS) job.events.splice(0, job.events.length - MAX_EVENTS);
        job.progress = reduceProgress(job.progress, ev);
        // No return: the raw output shows what the tool really printed, progress events included.
      } catch {
        /* not JSON: it is just a raw line */
      }
    }
    job.lseq += 1;
    job.lines.push({ seq: job.lseq, text: line, stream: job.src === "E" ? "err" : "out" });
    if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES);
  }

  _startJob(spark, job, cmd, { stdin = null, maxMs }) {
    this.jobs.set(spark.id, job);
    let child;
    try {
      child = this.spawnProcess(spark, cmd, { stdin: stdin != null });
    } catch (err) {
      this._finish(job, spark, { error: err instanceof Error ? err.message : String(err) });
      return job;
    }
    job.child = child;
    const outDec = new StringDecoder("utf8");
    const errDec = new StringDecoder("utf8");
    child.stdout?.on("data", (b) => {
      job.stdoutSeen = true;
      this._feed(job, outDec.write(b));
    });
    child.stderr?.on("data", (b) => this._feed(job, errDec.write(b)));
    child.on("error", (err) => this._finish(job, spark, { error: err.message }));
    child.on("close", (code) => this._finish(job, spark, { code }));
    if (stdin != null && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    }
    job.timer = setTimeout(() => {
      job.timedOut = true;
      this._killGroup(child);
    }, maxMs);
    job.timer.unref?.();
    return job;
  }

  _killGroup(child) {
    if (!child || child.exitCode != null || child.signalCode != null) return;
    const signal = (sig) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          /* gone */
        }
      }
    };
    signal("SIGTERM");
    const t = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
    t.unref?.();
  }

  /**
   * Start a benchmark run (detached on the Spark) and follow it.
   * @returns {{ ok: true, job: object } | { ok: false, reason: "busy", active: object }}
   */
  startRun(spark, { run, argv, env }) {
    const busy = this.activeJob(spark.id);
    if (busy && busy.kind !== "attach") return { ok: false, reason: "busy", active: this.summary(busy) };
    // A run whose watcher ended (detached, cancelled, failed watch) may still be running on the Spark.
    const orphan = this.store.list({ sparkId: spark.id }).find((r) => r.status === "running" && r.id !== run.id);
    if (orphan) return { ok: false, reason: "busy", active: { id: orphan.id, sparkId: spark.id, kind: "run", type: orphan.type, status: "running" } };
    if (busy) this._detach(busy, spark);
    const argvB64 = Buffer.from(argv.join("\0") + "\0", "utf8").toString("base64");
    const job = this._newJob(spark, { id: run.id, kind: "run", type: run.type });
    const cmd = buildRunProgram({ runId: run.id, argvB64, displayLine: run.command, nonce: job.nonce });
    this._startJob(spark, job, cmd, { stdin: secretsPayload(env), maxMs: RUN_WATCH_MAX_MS });
    this.onEvent({
      type: "tooleval.run.started",
      severity: "info",
      sparkId: spark.id,
      message: `${run.typeLabel ?? "Benchmark"} started${run.label ? ` (${run.label})` : ""}`,
    });
    return { ok: true, job };
  }

  /** Re-open the output of a run that was started earlier. */
  attachRun(spark, run) {
    const busy = this.activeJob(spark.id);
    if (busy) {
      if (busy.id === run.id) return { ok: true, job: busy };
      if (busy.kind !== "attach" && busy.kind !== "run") return { ok: false, reason: "busy", active: this.summary(busy) };
      if (busy.kind === "run") return { ok: false, reason: "busy", active: this.summary(busy) };
      this._detach(busy, spark);
    }
    const job = this._newJob(spark, { id: run.id, kind: "attach", type: run.type });
    this._startJob(spark, job, buildAttachProgram({ runId: run.id, nonce: job.nonce }), { maxMs: RUN_WATCH_MAX_MS });
    return { ok: true, job };
  }

  install(spark, { extras = [], upgrade = false } = {}) {
    const busy = this.activeJob(spark.id);
    if (busy && busy.kind !== "attach") return { ok: false, reason: "busy", active: this.summary(busy) };
    if (busy) this._detach(busy, spark);
    const job = this._newJob(spark, { id: `install-${crypto.randomBytes(3).toString("hex")}`, kind: "install", type: null });
    this._startJob(spark, job, buildInstallProgram({ extras, upgrade, nonce: job.nonce }), { maxMs: INSTALL_MAX_MS });
    return { ok: true, job };
  }

  /** Stop watching the live job. A benchmark run keeps going on the Spark. */
  cancelWatch(sparkId) {
    const job = this.activeJob(sparkId);
    if (!job) return false;
    job.cancelled = true;
    this._killGroup(job.child);
    return true;
  }

  _detach(job, spark) {
    job.cancelled = true;
    this._killGroup(job.child);
    this._finish(job, spark, { code: null });
  }

  /** Ask the tool to stop (TERM, then KILL) via the Spark, regardless of who is watching. */
  async stopRun(spark, runId) {
    const live = this.jobs.get(spark.id);
    if (live && live.id === runId) live.stopRequested = true;
    const res = await this.runOnce(spark, buildStopProgram({ runId }), { timeoutMs: 40_000 });
    return { ok: res.ok, output: res.output };
  }

  _finish(job, spark, { code = null, error = null } = {}) {
    if (job.status !== "running") return;
    clearTimeout(job.timer);
    const rest = job.splitter.flush();
    if (rest) this._line(job, rest);
    job.finishedAt = this.now();
    job.exitCode = job.markerExit != null && job.markerExit >= 0 ? job.markerExit : null;
    if (error) {
      job.status = "failed";
      job.error = error;
    } else if (job.cancelled) {
      job.status = "cancelled";
    } else if (job.timedOut) {
      job.status = "detached";
      job.error = "Stopped watching after the time limit. The run may still be going on the Spark.";
    } else if (job.exitCode === 0) {
      job.status = "completed";
    } else if (job.stopRequested && job.kind !== "install") {
      // The tool was killed on request, so it left no exit code behind.
      job.status = "stopped";
    } else if (job.exitCode != null) {
      job.status = "failed";
    } else if (job.kind !== "attach" && job.markerExit == null && !job.stdoutSeen && code != null && code !== 0) {
      // The connection (ssh exit 255) or the shell failed before the program printed anything: nothing started.
      job.status = "failed";
      job.error = `Could not reach the Spark or start the run (exit ${code}).`;
    } else {
      // The connection ended before the tool's exit code was seen: the run itself may still be alive.
      job.status = job.kind === "install" ? "failed" : "detached";
      job.error = "Lost the connection to the Spark before the run reported its result.";
    }
    void this._afterJob(job, spark).catch(() => {});
  }

  async _afterJob(job, spark) {
    if (job.kind === "install") {
      this.onEvent({
        type: `tooleval.install.${job.status}`,
        severity: job.status === "completed" ? "success" : "error",
        sparkId: job.sparkId,
        message: job.status === "completed" ? "Tool Eval Bench installed" : "Tool Eval Bench install failed",
      });
      return;
    }
    const run = this.store.get(job.id);
    if (!run) return;
    if (job.status === "detached") return; // still unknown; checkRun() settles it later
    if (job.kind === "attach" && job.cancelled) return;
    const finalStatus =
      job.status === "stopped"
        ? "stopped"
        : job.exitCode === 0
          ? "completed"
          : job.exitCode == null && job.status !== "failed"
            ? run.status
            : "failed";
    this.store.update(job.id, { status: finalStatus, exitCode: job.exitCode, finishedAt: job.finishedAt ?? this.now() });
    await this.captureResult(spark, job.id);
    const fresh = this.store.get(job.id);
    const score = fresh?.summary?.finalScore;
    this.onEvent({
      type: `tooleval.run.${finalStatus}`,
      severity: finalStatus === "completed" ? "success" : finalStatus === "stopped" ? "info" : "error",
      sparkId: job.sparkId,
      message:
        finalStatus === "completed"
          ? `${run.typeLabel ?? "Benchmark"} finished${score != null ? `: score ${score}` : ""}`
          : finalStatus === "stopped"
            ? `${run.typeLabel ?? "Benchmark"} stopped`
            : `${run.typeLabel ?? "Benchmark"} failed${job.exitCode != null ? ` (exit ${job.exitCode})` : ""}`,
    });
  }

  /** Pull result.json from the Spark, cache it locally, and store its headline numbers. */
  captureResult(spark, runId) {
    return this._once(`result:${spark.id}:${runId}`, () => this._captureResult(spark, runId));
  }

  async _captureResult(spark, runId) {
    const res = await this.runOnce(spark, buildReadResultProgram({ runId }), { timeoutMs: 90_000, stdoutOnly: true });
    if (res.overflow) return { ok: false, reason: "too-big" };
    const text = res.output.trim();
    if (!text || text === "__NORESULT__") return { ok: false, reason: "no-result" };
    if (text.startsWith("__TOOBIG__")) return { ok: false, reason: "too-big" };
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: "invalid-json" };
    }
    // The run may have been deleted while the file was being read: do not resurrect its cache.
    if (!this.store.get(runId)) return { ok: false, reason: "deleted" };
    if (!this.store.saveResult(runId, text)) return { ok: false, reason: "deleted" };
    const summary = summarizeResult(parsed);
    const run = this.store.get(runId);
    if (summary && run && summary.backend && summary.backend !== "unknown" && !summary.engineVersion && this.describeEngine) {
      try {
        applyProbedEngine(summary, await this.describeEngine(spark, run));
      } catch {
        /* the name from the result still stands */
      }
    }
    this.store.update(runId, { resultCached: true, summary });
    return { ok: true };
  }

  /** Settle a run whose watcher was lost: is it still alive, or how did it end? */
  async checkRun(spark, runId) {
    const res = await this.runOnce(spark, buildCheckProgram({ runId }), { timeoutMs: 40_000, stdoutOnly: true });
    const out = res.output.trim().split("\n").pop() ?? "";
    if (out === "ALIVE") return { state: "running" };
    if (out === "GONE") {
      this.store.update(runId, { status: "gone", finishedAt: this.now() });
      return { state: "gone" };
    }
    const m = /^EXIT=(-?\d+)$/.exec(out);
    if (!m) return { state: "unknown" };
    const code = Number.parseInt(m[1], 10);
    const run = this.store.get(runId);
    if (run && run.status === "running") {
      this.store.update(runId, { status: code === 0 ? "completed" : code < 0 ? "stopped" : "failed", exitCode: code >= 0 ? code : null, finishedAt: this.now() });
      await this.captureResult(spark, runId);
    }
    return { state: "finished", exitCode: code };
  }

  /** Remove the run's files on the Spark, best effort. */
  async removeRemote(spark, runId) {
    if (spark) await this.runOnce(spark, buildDeleteRunProgram({ runId }), { timeoutMs: 40_000, stdoutOnly: true }).catch(() => {});
  }

  /** Remove the run's files on the Spark (best effort) and forget it locally. */
  async deleteRun(spark, runId) {
    const removed = this.store.remove(runId);
    await this.removeRemote(spark, runId);
    return removed;
  }

  readJob(sparkId, jobId, { lineSince = 0, eventSince = 0 } = {}) {
    const job = this.jobs.get(sparkId);
    if (!job || job.id !== jobId) return null;
    return {
      job: this.summary(job),
      lines: job.lines.filter((l) => l.seq > lineSince),
      events: job.events.filter((e) => e.seq > eventSince),
      partial: job.status === "running" ? job.splitter.partial : "",
      progress: job.progress,
      nextLine: job.lseq,
      nextEvent: job.eseq,
    };
  }

  shutdown() {
    for (const job of this.jobs.values()) {
      if (job.status === "running") {
        job.cancelled = true;
        this._killGroup(job.child);
      }
    }
    for (const tunnel of this.uiTunnels.values()) tunnel.close();
    this.uiTunnels.clear();
    this.uiReady.clear();
  }

  removeSpark(sparkId) {
    this.cancelWatch(sparkId);
    this.jobs.delete(sparkId);
    this.uiTunnels.get(sparkId)?.close();
    this.uiTunnels.delete(sparkId);
    this.uiReady.delete(sparkId);
    this.store.removeSpark(sparkId);
  }
}
