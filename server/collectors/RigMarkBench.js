/**
 * RigMark Protocol 6 decode receipt, with an optional thinking / effort / temperature sweep.
 *
 * Each job draws one trial, builds the fifteen varied-v1 prompts, and runs every
 * selected sweep cell against those same tasks at concurrency 1 and a natural stop.
 * A Protocol 6 receipt uses an 8,192-token cap; the picklist can raise that up to the model window.
 * After a receipt cell, Protocol 6 captures matched ordinary generation and GPU telemetry.
 * DecodeBench is a different protocol and is not reused.
 */

import { randomBytes, randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWrite } from "../util/atomicWrite.js";
import {
  applyThinkingFlags,
  runStreamingRequest,
  thinkingOffFallbackBody,
  thinkingOffMinimalBody,
} from "./LlmStreaming.js";
import { benchBaseUrl } from "../../src/shared/llmTarget.js";
import { adoptBenchTarget } from "./benchTransport.js";
import { probeEngine } from "./qualityEngine.js";
import {
  RIGMARK_COMPARISON_ID,
  RIGMARK_DECODE_CAP,
  RIGMARK_DECODE_RUNS,
  RIGMARK_LANES,
  RIGMARK_SEED,
  RIGMARK_SYSTEM_PROMPT,
  gateRigmarkSample,
  normalizeRigmarkLanes,
  rigmarkCases,
  rigmarkSweepCells,
  sha256Hex,
  summariseRates,
} from "../../src/shared/rigmarkProtocol.js";
import { normalizeRigmarkMaxTokens } from "../../src/shared/rigmarkLimits.js";
import { rigmarkGenerationRequestCount } from "../../src/shared/rigmarkGeneration.js";
import { captureRigmarkGeneration, startRigmarkTelemetry } from "./RigMarkGeneration.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "../..");
const HISTORY_PATH =
  process.env.RIGMARK_BENCH_HISTORY_PATH || path.join(ROOT, "config", "rigmark-bench-history.json");
const ACTIVE_PATH =
  process.env.RIGMARK_BENCH_ACTIVE_PATH || path.join(ROOT, "config", "rigmark-bench-active.json");

const HISTORY_LIMIT = 30;
const PER_REQUEST_TIMEOUT_MS = 1_800_000;
const MAX_REQUEST_TIMEOUT_MS = 4 * 60 * 60 * 1000;

function requestTimeoutMs(maxTokens) {
  const scaled = Math.ceil(Math.max(1, Number(maxTokens) || 8192) / 8192) * PER_REQUEST_TIMEOUT_MS;
  return Math.min(MAX_REQUEST_TIMEOUT_MS, Math.max(PER_REQUEST_TIMEOUT_MS, scaled));
}
const DEFAULT_TEMPERATURES = [0];
const DEFAULT_THINKINGS = [true];
const DEFAULT_EFFORTS = ["low"];

function publicJob(job) {
  return {
    benchId: job.benchId,
    sparkId: job.sparkId,
    status: job.status,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    config: { ...job.config },
    progress: { ...job.progress },
    results: job.results,
    generation: job.generation ?? null,
    telemetry: job.telemetry ?? null,
    engine: job.engine ?? null,
    error: job.error,
    durationMs:
      job.completedAt != null ? job.completedAt - job.startedAt : Date.now() - job.startedAt,
  };
}

function reasoningDigest(text) {
  const value = String(text || "");
  return {
    reasoningChars: value.length,
    reasoningSha256: value ? createHash("sha256").update(value, "utf8").digest("hex") : null,
  };
}

function protocol5Body(modelId, userContent, temperature, maxTokens) {
  return {
    model: modelId || undefined,
    messages: [
      { role: "system", content: RIGMARK_SYSTEM_PROMPT },
      { role: "user", content: userContent },
    ],
    temperature,
    top_p: 1,
    seed: RIGMARK_SEED,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
  };
}

/** Ordered request bodies: receipt flags first, then recorded fallbacks if the engine 400s. */
export function rigmarkAttemptBodies(modelId, userContent, { temperature, thinking, effort, maxTokens = RIGMARK_DECODE_CAP }) {
  const base = protocol5Body(modelId, userContent, temperature, maxTokens);
  if (!thinking) {
    const flagged = applyThinkingFlags({ ...base }, modelId, false);
    return [
      { wiring: "thinking-off", body: flagged },
      { wiring: "thinking-off-fallback", body: thinkingOffFallbackBody(flagged) },
      { wiring: "thinking-off-minimal", body: thinkingOffMinimalBody(flagged) },
    ];
  }
  const attempts = [];
  if (effort) {
    attempts.push({ wiring: "protocol-effort", body: { ...base, reasoning_effort: effort } });
    attempts.push({
      wiring: "kwargs-effort",
      body: { ...base, chat_template_kwargs: { reasoning_effort: effort } },
    });
    const thinkingOn = applyThinkingFlags({ ...base }, modelId, true);
    thinkingOn.chat_template_kwargs.reasoning_effort = effort;
    attempts.push({ wiring: "thinking-on-kwargs", body: thinkingOn });
  } else {
    attempts.push({ wiring: "protocol-default", body: { ...base } });
    attempts.push({
      wiring: "thinking-on-kwargs",
      body: applyThinkingFlags({ ...base }, modelId, true),
    });
  }
  return attempts;
}

function isHttp400(error) {
  return typeof error === "string" && /^HTTP 400\b/.test(error);
}

async function runRigmarkSample({
  url,
  modelId,
  sampleCase,
  cell,
  abortSignal,
  apiKey,
  maxTokens = RIGMARK_DECODE_CAP,
  timeoutMs = PER_REQUEST_TIMEOUT_MS,
}) {
  const attempts = rigmarkAttemptBodies(modelId, sampleCase.userContent, { ...cell, maxTokens });
  const rejections = [];
  let last = null;
  for (let i = 0; i < attempts.length; i += 1) {
    if (abortSignal?.aborted) {
      return { error: "Cancelled", gate: { valid: false, error: "Cancelled" }, flagStatus: "cancelled" };
    }
    const attempt = attempts[i];
    const timeout = AbortSignal.any
      ? AbortSignal.any([abortSignal, AbortSignal.timeout(timeoutMs)].filter(Boolean))
      : abortSignal;
    const result = await runStreamingRequest(url, attempt.body, timeout, {
      collectReceipt: true,
      apiKey,
      thinking: cell.thinking,
    });
    last = { attempt, result };
    if (!result.error) {
      const output = String(result.answer || "");
      const gate = gateRigmarkSample(
        {
          output,
          finishReason: result.finishReason,
          streamDoneMarker: result.streamDoneMarker,
        },
        sampleCase.spec
      );
      const decodeTps =
        result.completionTokens > 1 && result.measuredSseEvents < 2
          ? 0
          : result.decodeTps;
      return {
        kind: sampleCase.kind,
        run: sampleCase.run,
        prompt: sampleCase.prompt,
        nonce: sampleCase.nonce,
        spec: sampleCase.spec,
        output,
        ...reasoningDigest(result.reasoning),
        finishReason: result.finishReason ?? null,
        streamDoneMarker: result.streamDoneMarker === true,
        completionTokens: result.completionTokens,
        decodeTokens: result.decodeTokens,
        decodeTps,
        ttftMs: result.ttftMs,
        timeToLastOutputMs: result.tLast != null && result.t0 != null ? Math.round((result.tLast - result.t0) * 100) / 100 : result.totalMs,
        measuredSseEvents: result.measuredSseEvents ?? 0,
        gate,
        wiring: attempt.wiring,
        flagStatus: rejections.length ? "fallback" : "accepted",
        flagRejections: rejections,
        error: decodeTps === 0 && result.completionTokens > 1 && result.measuredSseEvents < 2
          ? "decode rate unavailable: completion buffered into one SSE event"
          : null,
      };
    }
    if (isHttp400(result.error) && i < attempts.length - 1) {
      rejections.push({ wiring: attempt.wiring, error: result.error });
      continue;
    }
    return {
      kind: sampleCase.kind,
      run: sampleCase.run,
      prompt: sampleCase.prompt,
      nonce: sampleCase.nonce,
      spec: sampleCase.spec,
      output: String(result.answer || ""),
      ...reasoningDigest(result.reasoning),
      finishReason: result.finishReason ?? null,
      streamDoneMarker: result.streamDoneMarker === true,
      completionTokens: result.completionTokens || 0,
      decodeTokens: result.decodeTokens || 0,
      decodeTps: 0,
      ttftMs: result.ttftMs || 0,
      timeToLastOutputMs: result.totalMs || 0,
      measuredSseEvents: result.measuredSseEvents ?? 0,
      gate: { valid: false, error: result.error || "request failed" },
      wiring: attempt.wiring,
      flagStatus: rejections.length || isHttp400(result.error) ? "rejected" : "error",
      flagRejections: isHttp400(result.error)
        ? [...rejections, { wiring: attempt.wiring, error: result.error }]
        : rejections,
      error: result.error || "request failed",
    };
  }
  return {
    kind: sampleCase.kind,
    run: sampleCase.run,
    error: last?.result?.error || "request failed",
    gate: { valid: false, error: last?.result?.error || "request failed" },
    flagStatus: "rejected",
    flagRejections: rejections,
  };
}

function summariseLane(samples) {
  const rates = samples.map((sample) => sample.decodeTps).filter((n) => Number.isFinite(n) && n > 0);
  const last = samples.map((sample) => sample.timeToLastOutputMs / 1000).filter((n) => Number.isFinite(n));
  return {
    decodeTps: summariseRates(rates),
    timeToLastOutputSeconds: summariseRates(last),
    gate: {
      passed: samples.filter((sample) => sample.gate?.valid).length,
      total: samples.length,
    },
    outputTokens: samples.map((sample) => sample.completionTokens || 0),
    flagRejected: samples.some((sample) => sample.flagStatus === "fallback" || sample.flagStatus === "rejected"),
  };
}

export class RigMarkBenchManager {
  constructor({ historyPath = HISTORY_PATH, activePath = ACTIVE_PATH } = {}) {
    this.jobs = new Map();
    this.activeBySpark = new Map();
    this.historyBySpark = new Map();
    this.historyPath = historyPath;
    this.activePath = activePath;
    this._onEvent = null;
    this._loadHistory();
    this._recoverInterruptedActive();
  }

  setEventSink(fn) {
    this._onEvent = typeof fn === "function" ? fn : null;
  }

  _emitFinished(job) {
    if (!this._onEvent) return;
    try {
      this._onEvent("rigmark", job);
    } catch {
      /* event recording must never break the bench */
    }
  }

  activeCount() {
    return this.activeBySpark.size;
  }

  getJob(benchId) {
    const job = this.jobs.get(benchId);
    if (job) return publicJob(job);
    for (const list of this.historyBySpark.values()) {
      const found = list.find((item) => item.benchId === benchId);
      if (found) return found;
    }
    return null;
  }

  getActive(sparkId) {
    const id = this.activeBySpark.get(sparkId);
    if (!id) return null;
    const job = this.jobs.get(id);
    return job ? publicJob(job) : null;
  }

  getHistory(sparkId) {
    return this.historyBySpark.get(sparkId) || [];
  }

  getLast(sparkId, port = null) {
    const hist = this.getHistory(sparkId);
    if (!hist.length) return null;
    if (port != null) {
      const match = hist.find((job) => job.config?.port === Number(port));
      if (match) return match;
    }
    return hist[0] || null;
  }

  clearHistory(sparkId, port = null) {
    const p = port != null ? Number(port) : null;
    if (p != null && Number.isInteger(p)) {
      const list = this.getHistory(sparkId).filter((job) => job.config?.port !== p);
      if (list.length) this.historyBySpark.set(sparkId, list);
      else this.historyBySpark.delete(sparkId);
    } else {
      this.historyBySpark.delete(sparkId);
    }
    this._saveHistory();
    return { ok: true };
  }

  start(opts) {
    const {
      sparkId,
      lanIp,
      port,
      modelId,
      backend = null,
      lanes: rawLanes,
      thinkings: rawThinkings,
      efforts: rawEfforts,
      temperatures: rawTemps,
      maxTokens: rawMaxTokens,
      contextLength: rawContextLength,
      trial: rawTrial,
      apiKey = null,
      resolveTarget = null,
      host: rawHost = null,
      tls: rawTls = false,
      provider: rawProvider = null,
      sampleHardware = null,
      local = false,
    } = opts;

    if (this.activeBySpark.has(sparkId)) {
      const err = new Error("A RigMark benchmark is already running for this Spark");
      err.status = 409;
      throw err;
    }

    const lanes = normalizeRigmarkLanes(rawLanes);
    if (!lanes.length) {
      const err = new Error("Select at least one lane (code, prose, or structured)");
      err.status = 400;
      throw err;
    }
    const thinkings = Array.isArray(rawThinkings) && rawThinkings.length
      ? [...new Set(rawThinkings.map((value) => value === true || value === "true" || value === "on"))]
      : [...DEFAULT_THINKINGS];
    const efforts = Array.isArray(rawEfforts) && rawEfforts.length
      ? rawEfforts.map((value) => String(value))
      : [...DEFAULT_EFFORTS];
    const temperatures = Array.isArray(rawTemps) && rawTemps.length
      ? rawTemps.map((value) => Number(value))
      : [...DEFAULT_TEMPERATURES];
    const maxTokens = normalizeRigmarkMaxTokens(rawMaxTokens, rawContextLength);
    let cells;
    try {
      cells = rigmarkSweepCells({ lanes, thinkings, efforts, temperatures, maxTokens });
    } catch (err) {
      err.status = 400;
      throw err;
    }

    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      const err = new Error("Invalid LLM port");
      err.status = 400;
      throw err;
    }

    const trial = typeof rawTrial === "string" && rawTrial.trim() ? rawTrial.trim() : randomBytes(12).toString("hex");
    const cases = rigmarkCases(trial, RIGMARK_COMPARISON_ID).filter((item) => lanes.includes(item.kind));
    const benchId = randomUUID();
    const abort = new AbortController();
    const job = {
      benchId,
      sparkId,
      status: "running",
      startedAt: Date.now(),
      completedAt: null,
      config: {
        port: p,
        modelId: modelId || null,
        protocol: 6,
        generator: "varied-v1",
        comparisonId: RIGMARK_COMPARISON_ID,
        trial,
        seed: RIGMARK_SEED,
        maxTokens,
        lanes,
        thinkings,
        efforts: thinkings.includes(true) ? efforts : [],
        temperatures,
        cells: cells.map(({ thinking, effort, temperature, receipt }) => ({
          thinking,
          effort,
          temperature,
          receipt,
          protocol5: false,
        })),
        ...(rawProvider
          ? { provider: String(rawProvider).trim() }
          : rawHost
            ? { host: String(rawHost).trim(), tls: Boolean(rawTls) }
            : {}),
      },
      progress: {
        completedSamples: 0,
        totalSamples: cells.length * cases.length
          + (cells.some((cell) => cell.receipt) && lanes.length === 3
            ? rigmarkGenerationRequestCount(modelId)
            : 0),
        currentCell: null,
        currentLane: null,
        currentRun: null,
        message: "Starting RigMark…",
        liveTps: null,
      },
      results: [],
      generation: null,
      telemetry: null,
      engine: null,
      error: null,
      _abort: abort,
      _apiKey: apiKey,
      _backend: backend,
      _resolveTarget: resolveTarget,
      _closeTarget: null,
      _lanIp: lanIp,
      _cases: cases,
      _sampleHardware: typeof sampleHardware === "function" ? sampleHardware : null,
      _local: Boolean(local),
    };
    this.jobs.set(benchId, job);
    this.activeBySpark.set(sparkId, benchId);
    this._checkpointActive();
    this._runJob(job).catch((err) => {
      if (job.status === "running") {
        job.status = "failed";
        job.error = err?.message || String(err);
        job.progress.message = "Failed";
        job.completedAt = Date.now();
        this.activeBySpark.delete(sparkId);
        this._pushHistory(job);
        this._checkpointActive();
      }
    });
    return publicJob(job);
  }

  cancel(sparkId, benchId) {
    const job = this.jobs.get(benchId);
    if (!job || job.sparkId !== sparkId) return null;
    if (job.status === "running") {
      job._abort.abort();
      job.progress.message = "Cancelling…";
    }
    return publicJob(job);
  }

  interruptAll(reason = "Interrupted — server shutting down") {
    for (const job of this.jobs.values()) {
      if (job.status !== "running") continue;
      try {
        job._abort?.abort();
      } catch {
        /* ignore */
      }
      try {
        job._closeTarget?.();
      } catch {
        /* ignore */
      }
      job.status = "failed";
      job.error = reason;
      job.progress.message = "Interrupted";
      job.completedAt = Date.now();
      this.activeBySpark.delete(job.sparkId);
      this._pushHistory(job);
    }
    this._writeActiveFile([]);
  }

  async _runJob(job) {
    let host = job._lanIp;
    let port = job.config.port;
    let tls = Boolean(job.config.tls);
    let resolved = null;
    let telemetry = null;
    try {
      if (typeof job._resolveTarget === "function") {
        job.progress.message = "Connecting to LLM…";
        this._checkpointActive();
        const target = await job._resolveTarget({
          onStatus: (msg) => {
            if (typeof msg === "string" && msg) job.progress.message = msg;
            this._checkpointActive();
          },
          signal: job._abort.signal,
        });
        resolved = target;
        adoptBenchTarget(target);
        host = target?.host || host;
        port = Number.isInteger(target?.port) ? target.port : port;
        if (target?.tls != null) tls = Boolean(target.tls);
        job._closeTarget = typeof target?.close === "function" ? target.close : null;
      }
      const baseUrl = benchBaseUrl(resolved, { host, port, tls });
      const url = `${baseUrl.replace(/\/$/, "")}/v1/chat/completions`;
      telemetry = startRigmarkTelemetry(job._sampleHardware, { local: job._local });
      if (!job._abort.signal.aborted) {
        job.progress.message = "Probing engine…";
        this._checkpointActive();
        try {
          job.engine = await probeEngine(baseUrl, {
            modelId: job.config.modelId,
            apiKey: job._apiKey,
            signal: job._abort.signal,
            backend: job._backend,
            logprobs: false,
          });
        } catch (err) {
          job.engine = { record: null, capabilities: null, error: err?.message || String(err), probedAt: Date.now() };
        }
        if (!job.config.modelId && job.engine?.record?.modelId) job.config.modelId = job.engine.record.modelId;
        const probedContext = Number(job.engine?.record?.contextLength);
        if (Number.isFinite(probedContext) && probedContext > 0) {
          normalizeRigmarkMaxTokens(job.config.maxTokens, probedContext);
        }
        const decodeSamples = job.config.cells.length * job._cases.length;
        const generationSamples =
          job.config.cells.some((cell) => cell.receipt) && job.config.lanes.length === 3
            ? rigmarkGenerationRequestCount(job.config.modelId)
            : 0;
        job.progress.totalSamples = decodeSamples + generationSamples;
      }

      for (const cell of job.config.cells) {
        if (job._abort.signal.aborted) break;
        const cellResult = {
          ...cell,
          lanes: {},
          samples: [],
        };
        for (const sampleCase of job._cases) {
          if (job._abort.signal.aborted) break;
          job.progress.currentCell = cell;
          job.progress.currentLane = sampleCase.kind;
          job.progress.currentRun = sampleCase.run;
          job.progress.message = `Running ${sampleCase.kind} ${sampleCase.run}/${RIGMARK_DECODE_RUNS} · temp ${cell.temperature} · thinking ${cell.thinking ? "on" : "off"}${cell.thinking ? ` · effort ${cell.effort || "default"}` : ""}`;
          this._checkpointActive();
          const sample = await runRigmarkSample({
            url,
            modelId: job.config.modelId,
            sampleCase,
            cell,
            abortSignal: job._abort.signal,
            apiKey: job._apiKey,
            maxTokens: job.config.maxTokens,
            timeoutMs: requestTimeoutMs(job.config.maxTokens),
          });
          cellResult.samples.push(sample);
          job.progress.completedSamples += 1;
          job.progress.liveTps = sample.decodeTps || job.progress.liveTps;
          this._checkpointActive();
        }
        for (const lane of job.config.lanes) {
          cellResult.lanes[lane] = summariseLane(cellResult.samples.filter((sample) => sample.kind === lane));
        }
        job.results.push(cellResult);
      }

      const receiptCell = job.results.find((cell) => cell.receipt);
      if (
        !job._abort.signal.aborted &&
        receiptCell &&
        job.config.lanes.length === 3
      ) {
        job.progress.currentCell = receiptCell;
        job.progress.currentLane = null;
        job.progress.currentRun = null;
        job.progress.message = "Capturing Protocol 6 generation…";
        this._checkpointActive();
        try {
          job.generation = await captureRigmarkGeneration({
            url,
            modelId: job.config.modelId,
            trial: job.config.trial,
            abortSignal: job._abort.signal,
            apiKey: job._apiKey,
            onProgress: (done, total, width, mode) => {
              job.progress.message = `Generation ${mode} · ${width} client${width === 1 ? "" : "s"} · ${done}/${total}`;
              job.progress.completedSamples += 1;
              this._checkpointActive();
            },
          });
        } catch (err) {
          job.generation = {
            probe: null,
            error: err?.message || String(err),
            readiness: {},
          };
        }
      }

      if (job._abort.signal.aborted) {
        job.status = "cancelled";
        job.error = "Cancelled by user";
        job.progress.message = "Cancelled";
      } else if (job.status === "running") {
        job.status = "completed";
        job.progress.message = "Done";
        job.progress.currentCell = null;
        job.progress.currentLane = null;
        job.progress.currentRun = null;
      }
    } catch (err) {
      if (job.status === "running") {
        if (job._abort.signal.aborted) {
          job.status = "cancelled";
          job.error = "Cancelled by user";
          job.progress.message = "Cancelled";
        } else {
          job.status = "failed";
          job.error = err?.message || String(err);
          job.progress.message = "Failed";
        }
      }
    } finally {
      try {
        job.telemetry = telemetry
          ? await telemetry.finish()
          : { scope: "unavailable", samples: [], peakSmClockMHz: null };
      } catch {
        job.telemetry = { scope: "unavailable", samples: [], peakSmClockMHz: null };
      }
      try {
        job._closeTarget?.();
      } catch {
        /* ignore */
      }
      job._closeTarget = null;
      if (job.completedAt == null) job.completedAt = Date.now();
      this.activeBySpark.delete(job.sparkId);
      this._pushHistory(job);
      this._checkpointActive();
      this._emitFinished(job);
    }
  }

  _loadHistory() {
    try {
      if (!fs.existsSync(this.historyPath)) return;
      const data = JSON.parse(fs.readFileSync(this.historyPath, "utf8"));
      if (!data || typeof data !== "object") return;
      for (const [sparkId, list] of Object.entries(data)) {
        if (!Array.isArray(list)) continue;
        const cleaned = list
          .filter((job) => job && typeof job === "object" && job.benchId && job.sparkId)
          .slice(0, HISTORY_LIMIT)
          .map((job) => ({
            ...job,
            status: job.status === "running" ? "cancelled" : job.status || "completed",
          }));
        if (cleaned.length) this.historyBySpark.set(sparkId, cleaned);
      }
    } catch (err) {
      console.warn("[RigMarkBench] failed to load history:", err?.message || err);
    }
  }

  _recoverInterruptedActive() {
    const leftovers = this._readActiveFile();
    if (!leftovers.length) return;
    for (const snap of leftovers) {
      if (!snap?.benchId || !snap?.sparkId) continue;
      if (this.getHistory(snap.sparkId).some((job) => job.benchId === snap.benchId)) continue;
      const interrupted = {
        ...snap,
        status: "failed",
        error: snap.error || "Interrupted — server restarted while the benchmark was running",
        completedAt: snap.completedAt || Date.now(),
        progress: { ...(snap.progress || {}), message: "Interrupted" },
      };
      this.jobs.set(interrupted.benchId, interrupted);
      this._pushHistory(interrupted);
    }
    this._writeActiveFile([]);
  }

  _readActiveFile() {
    try {
      if (!fs.existsSync(this.activePath)) return [];
      const data = JSON.parse(fs.readFileSync(this.activePath, "utf8"));
      if (Array.isArray(data)) return data;
      if (data && typeof data === "object" && Array.isArray(data.jobs)) return data.jobs;
      return [];
    } catch {
      return [];
    }
  }

  _writeActiveFile(jobs) {
    try {
      atomicWrite(this.activePath, JSON.stringify({ jobs }, null, 2), 0o600);
    } catch (err) {
      console.warn("[RigMarkBench] failed to save active jobs:", err?.message || err);
    }
  }

  _checkpointActive() {
    const running = [];
    for (const job of this.jobs.values()) {
      if (job.status === "running") running.push(publicJob(job));
    }
    this._writeActiveFile(running);
  }

  _pushHistory(job) {
    const list = this.historyBySpark.get(job.sparkId) || [];
    const pub = publicJob(job);
    const existing = list.findIndex((item) => item.benchId === pub.benchId);
    if (existing >= 0) list.splice(existing, 1);
    list.unshift(pub);
    this.historyBySpark.set(job.sparkId, list.slice(0, HISTORY_LIMIT));
    this._saveHistory();
  }

  _saveHistory() {
    try {
      const out = {};
      for (const [sparkId, list] of this.historyBySpark.entries()) out[sparkId] = list;
      atomicWrite(this.historyPath, JSON.stringify(out, null, 2), 0o600);
    } catch (err) {
      console.warn("[RigMarkBench] failed to save history:", err?.message || err);
    }
  }
}

export const rigmarkBenchManager = new RigMarkBenchManager();

export const RIGMARK_BENCH_DEFAULTS = {
  protocol: 6,
  lanes: [...RIGMARK_LANES],
  temperatures: [0, 0.2, 0.7, 1],
  defaultTemperatures: [0],
  defaultThinkings: [true],
  defaultEfforts: ["low"],
  maxTokens: RIGMARK_DECODE_CAP,
  seed: RIGMARK_SEED,
  comparisonId: RIGMARK_COMPARISON_ID,
};

export { HISTORY_PATH, ACTIVE_PATH, sha256Hex };
