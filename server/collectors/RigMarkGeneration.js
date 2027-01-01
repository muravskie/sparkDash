/**
 * Protocol 6 ordinary generation capture and observational GPU telemetry.
 * Decode receipts stay independent: a failed generation load does not fail the run.
 */

import { fetch as undiciFetch } from "undici";
import { LLM_STREAM_AGENT } from "./LlmStreaming.js";
import { adaptProviderBody, benchHeaders } from "./benchTransport.js";
import {
  RIGMARK_ANSWERS_PROBE,
  RIGMARK_GENERATION_PLAN,
  RIGMARK_VISIBLE_PROBE,
  rigmarkAnswerCases,
  rigmarkAnswerFamily,
  rigmarkGenerationNonce,
  rigmarkGenerationReadiness,
  rigmarkVisiblePrompts,
  visibleAnswerReply,
} from "../../src/shared/rigmarkGeneration.js";

const GENERATION_TIMEOUT_MS = 1_800_000;

async function runChatJson(url, body, signal, apiKey) {
  const headers = benchHeaders({
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const key = apiKey != null ? String(apiKey).trim() : "";
  if (key) headers.Authorization = `Bearer ${key}`;
  const timeout = AbortSignal.any
    ? AbortSignal.any([signal, AbortSignal.timeout(GENERATION_TIMEOUT_MS)].filter(Boolean))
    : signal;
  const started = Date.now();
  try {
    const response = await undiciFetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(adaptProviderBody(body)),
      signal: timeout,
      dispatcher: LLM_STREAM_AGENT,
    });
    const raw = await response.text();
    if (!response.ok) {
      return {
        error: `HTTP ${response.status}: ${raw.slice(0, 200)}`,
        text: "",
        reasoning: "",
        finish: null,
        usage: null,
        tokens: null,
        startedAt: started,
        endedAt: Date.now(),
      };
    }
    const parsed = JSON.parse(raw);
    const choice = parsed?.choices?.[0] || {};
    const message = choice.message || {};
    return {
      error: null,
      text: String(message.content || ""),
      reasoning: String(message.reasoning_content || message.reasoning || ""),
      finish: choice.finish_reason ?? null,
      usage: parsed.usage ?? null,
      tokens: choice.logprobs?.content ?? null,
      startedAt: started,
      endedAt: Date.now(),
    };
  } catch (err) {
    return {
      error: err?.name === "TimeoutError" || err?.name === "AbortError"
        ? (signal?.aborted ? "Cancelled" : "Timed out")
        : (err?.message || String(err)),
      text: "",
      reasoning: "",
      finish: null,
      usage: null,
      tokens: null,
      startedAt: started,
      endedAt: Date.now(),
    };
  }
}

async function runWidth(url, modelId, requests, width, mode, { abortSignal, apiKey, answers, expected, onProgress }) {
  const responses = [];
  for (let pos = 0; pos < requests.length; pos += width) {
    if (abortSignal?.aborted) break;
    const group = requests.slice(pos, pos + width);
    const epoch = Date.now();
    const batch = await Promise.all(group.map(async (payload, offset) => {
      const body = { ...payload, model: modelId || undefined };
      if (mode === "trace") {
        body.logprobs = true;
        body.top_logprobs = RIGMARK_GENERATION_PLAN.topLogprobs;
      }
      onProgress?.(pos + offset + 1, requests.length, width, mode);
      const result = await runChatJson(url, body, abortSignal, apiKey);
      const item = {
        text: result.text,
        reasoning: answers ? Boolean(result.reasoning) : result.reasoning,
        finish: result.finish,
        usage: answers ? undefined : result.usage,
        error: result.error,
        startS: (result.startedAt - epoch) / 1000,
        endS: (result.endedAt - epoch) / 1000,
      };
      if (mode === "trace") item.tokens = result.tokens;
      if (answers) {
        item.exact = visibleAnswerReply({ ...item, reasoning: result.reasoning }) && result.text === expected[pos + offset];
        item.task = expected.tasks?.[pos + offset] ?? null;
      }
      return item;
    }));
    responses.push(...batch);
  }
  return { width, mode, responses };
}

/**
 * Capture Protocol 6 generation for one receipt.
 * @param {{ url: string, modelId: string | null, trial: string, abortSignal?: AbortSignal, apiKey?: string | null, onProgress?: Function }} opts
 */
export async function captureRigmarkGeneration({
  url,
  modelId,
  trial,
  abortSignal,
  apiKey = null,
  onProgress = null,
}) {
  const family = rigmarkAnswerFamily(modelId);
  const nonce = rigmarkGenerationNonce(trial);
  const rows = [];
  if (family) {
    const cases = rigmarkAnswerCases(family);
    const requests = cases.map((item) => item.request);
    const expected = cases.map((item) => item.expected);
    expected.tasks = cases.map((item) => item.task);
    for (const width of RIGMARK_GENERATION_PLAN.groups) {
      for (let repeat = 0; repeat < RIGMARK_GENERATION_PLAN.repeats; repeat += 1) {
        if (abortSignal?.aborted) break;
        rows.push(await runWidth(url, modelId, requests, width, "plain", {
          abortSignal, apiKey, answers: true, expected, onProgress,
        }));
      }
    }
    const generation = { probe: RIGMARK_ANSWERS_PROBE, family, nonce, model: modelId, rows };
    return { ...generation, readiness: rigmarkGenerationReadiness(generation) };
  }

  const requests = rigmarkVisiblePrompts(nonce);
  for (const width of RIGMARK_GENERATION_PLAN.groups) {
    const modes = [...Array(RIGMARK_GENERATION_PLAN.repeats).fill("plain"), "trace"];
    for (const mode of modes) {
      if (abortSignal?.aborted) break;
      rows.push(await runWidth(url, modelId, requests, width, mode, {
        abortSignal, apiKey, answers: false, expected: [], onProgress,
      }));
    }
  }
  const generation = { probe: RIGMARK_VISIBLE_PROBE, nonce, model: modelId, plan: RIGMARK_GENERATION_PLAN, rows };
  return { ...generation, readiness: rigmarkGenerationReadiness(generation) };
}

export function startRigmarkTelemetry(sampleHardware, { local = false } = {}) {
  const samples = [];
  const started = Date.now();
  let stopped = false;
  let wake = () => {};
  const loop = (async () => {
    if (typeof sampleHardware !== "function") return;
    while (!stopped) {
      try {
        const sample = await sampleHardware();
        if (sample && typeof sample === "object") {
          samples.push({ tMs: Date.now() - started, ...sample });
        }
      } catch {
        /* telemetry must never fail the receipt */
      }
      if (stopped) break;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  })();
  return {
    async finish() {
      stopped = true;
      wake();
      await loop;
      const clocks = samples
        .map((sample) => Number(sample.smClockMHz))
        .filter((value) => Number.isFinite(value));
      return {
        scope: typeof sampleHardware === "function" ? (local ? "runner" : "unit") : "unavailable",
        samples,
        peakSmClockMHz: clocks.length ? Math.max(...clocks) : null,
      };
    },
  };
}
