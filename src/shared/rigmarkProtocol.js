/**
 * Protocol 6 RigMark decode receipt: the same varied-v1 prompts as Protocol 5,
 * plus matched ordinary generation after a clean receipt cell.
 * Reimplemented from the published SparkModelBench / RigMark protocol, not copied.
 */

import { createHash } from "node:crypto";

export const RIGMARK_PROTOCOL_VERSION = 6;
export const RIGMARK_DECODE_GENERATOR = "varied-v1";
export const RIGMARK_COMPARISON_ID = "sparkmodelbench-v1";
export const RIGMARK_SEED = 20260905;
export const RIGMARK_DECODE_RUNS = 5;
export const RIGMARK_DECODE_CAP = 8192;
export const RIGMARK_NONCE_VERSION = "1.1.0";
export const RIGMARK_SYSTEM_PROMPT =
  "Work carefully and give a complete, technically precise answer. Do not mention benchmarking or the request nonce.";

export const RIGMARK_LANES = /** @type {const} */ (["code", "prose", "structured"]);
export const RIGMARK_TEMPERATURES = /** @type {const} */ ([0, 0.2, 0.7, 1]);
export const RIGMARK_EFFORTS = /** @type {const} */ (["", "low", "medium", "high", "xhigh"]);

const CODE = [
  "TTL cache with Get, Set and lazy expiry",
  "sliding window rate limiter with AllowN and Reset",
  "deduplication set with Seen and expiry",
  "retry budget with Consume and periodic replenishment",
  "rolling event counter with Add and Count over a fixed window",
];

const PROSE = [
  "use managed databases or operate them internally",
  "cache API results at the edge or scale the origin",
  "use spot instances for batch jobs or reserve capacity",
  "build an observability stack or buy a hosted service",
  "replicate storage across regions or rely on backups",
];

const KEYS = [
  ["size", "area"],
  ["value", "squared"],
  ["side", "tiles"],
  ["width", "cells"],
  ["rank", "score"],
];

export function sha256Hex(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

/** RigMark nonce: first 32 hex chars of SHA256("1.1.0:<comparison-id>:decode:<kind>:<run>"). */
export function rigmarkNonce(comparisonId, kind, run) {
  const source = [RIGMARK_NONCE_VERSION, comparisonId, "decode", kind, String(run)].join(":");
  return sha256Hex(source).slice(0, 32);
}

function draw(trial, label) {
  return BigInt(`0x${sha256Hex(`smb5/${trial}/${label}`)}`);
}

/** Python `str(tuple)` for the two-string structured keys: `('size', 'area')`. */
function choiceLabel(kind, item) {
  if (kind === "structured") return `${kind}/('${item[0]}', '${item[1]}')`;
  return `${kind}/${item}`;
}

function sortedChoices(trial, kind, choices) {
  return [...choices].sort((a, b) => {
    const left = draw(trial, choiceLabel(kind, a));
    const right = draw(trial, choiceLabel(kind, b));
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/**
 * The fifteen Protocol 6 decode cases for one trial, in request order.
 * @param {string} trial
 * @param {string} [comparisonId]
 */
export function rigmarkCases(trial, comparisonId = RIGMARK_COMPARISON_ID) {
  if (typeof trial !== "string" || !trial.trim()) {
    throw new Error("missing trial seed");
  }
  const catalogs = { code: CODE, prose: PROSE, structured: KEYS };
  /** @type {Array<{ kind: "code" | "prose" | "structured", run: number, prompt: string, spec: null | { a: string, b: string, start: number }, nonce: string, userContent: string }>} */
  const out = [];
  for (const kind of RIGMARK_LANES) {
    const ordered = sortedChoices(trial, kind, catalogs[kind]);
    ordered.forEach((item, index) => {
      const run = index + 1;
      const value = draw(trial, `${kind}/${run}`);
      let prompt;
      /** @type {null | { a: string, b: string, start: number }} */
      let spec = null;
      if (kind === "code") {
        prompt =
          `Implement a compact, production-quality Go package for one concurrency-safe ${item}. ` +
          "Include an injectable clock, constructor validation, and table-driven tests using a fake clock. " +
          `Include a boundary test at ${10 + Number(value % 90n)} seconds. Return only one implementation code block ` +
          "and one test code block, each with its filename, and no prose. Keep the complete answer below 1,100 words.";
      } else if (kind === "prose") {
        prompt =
          "Write a thoughtful internal engineering memo of roughly 700 words. A team of " +
          `${5 + Number(value % 16n)} engineers with a monthly budget of USD ${10 + Number((value / 16n) % 80n)},000 ` +
          `must decide whether to ${item}. Weave cost, latency, reliability, opportunity cost, ` +
          "and reversibility into natural prose. Make a clear recommendation, acknowledge uncertainty, and avoid lists.";
      } else {
        const [a, b] = item;
        const start = 1 + 10 * (run - 1) + Number(value % 10n);
        spec = { a, b, start };
        prompt =
          "Return a JSON array containing 50 objects. Each object must have exactly the integer fields " +
          `${a} and ${b}, where ${a} runs from ${start} through ${start + 49} and ${b} is ${a} multiplied by itself. ` +
          "Output only valid JSON with no Markdown fence or commentary.";
      }
      const nonce = rigmarkNonce(comparisonId, kind, run);
      out.push({
        kind,
        run,
        prompt,
        spec,
        nonce,
        userContent: `Request nonce: ${nonce}\n\n${prompt}`,
      });
    });
  }
  return out;
}

function skipWs(text, i) {
  while (i < text.length && (text[i] === " " || text[i] === "\n" || text[i] === "\r" || text[i] === "\t")) i += 1;
  return i;
}

/**
 * Parse JSON and reject duplicate object keys and non-integer numbers in structured answers.
 * @param {string} text
 */
export function parseJsonUnique(text, { integersOnly = false } = {}) {
  const src = String(text ?? "");
  let i = 0;

  function fail(message) {
    const err = new Error(message);
    err.name = "SyntaxError";
    throw err;
  }

  function parseValue() {
    i = skipWs(src, i);
    const ch = src[i];
    if (ch === "{") return parseObject();
    if (ch === "[") return parseArray();
    if (ch === '"') return parseString();
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    if (src.startsWith("true", i)) {
      i += 4;
      return true;
    }
    if (src.startsWith("false", i)) {
      i += 5;
      return false;
    }
    if (src.startsWith("null", i)) {
      i += 4;
      return null;
    }
    fail("invalid JSON");
  }

  function parseObject() {
    i += 1;
    const obj = {};
    const seen = new Set();
    i = skipWs(src, i);
    if (src[i] === "}") {
      i += 1;
      return obj;
    }
    while (i < src.length) {
      i = skipWs(src, i);
      if (src[i] !== '"') fail("invalid JSON");
      const key = parseString();
      if (seen.has(key)) fail("duplicate JSON key");
      seen.add(key);
      i = skipWs(src, i);
      if (src[i] !== ":") fail("invalid JSON");
      i += 1;
      obj[key] = parseValue();
      i = skipWs(src, i);
      if (src[i] === ",") {
        i += 1;
        continue;
      }
      if (src[i] === "}") {
        i += 1;
        return obj;
      }
      fail("invalid JSON");
    }
    fail("invalid JSON");
  }

  function parseArray() {
    i += 1;
    const arr = [];
    i = skipWs(src, i);
    if (src[i] === "]") {
      i += 1;
      return arr;
    }
    while (i < src.length) {
      arr.push(parseValue());
      i = skipWs(src, i);
      if (src[i] === ",") {
        i += 1;
        continue;
      }
      if (src[i] === "]") {
        i += 1;
        return arr;
      }
      fail("invalid JSON");
    }
    fail("invalid JSON");
  }

  function parseString() {
    i += 1;
    let out = "";
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"') {
        i += 1;
        return out;
      }
      if (ch === "\\") {
        const next = src[i + 1];
        const map = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (next === "u") {
          const hex = src.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("invalid JSON");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
        if (!(next in map)) fail("invalid JSON");
        out += map[next];
        i += 2;
        continue;
      }
      if (ch < " ") fail("invalid JSON");
      out += ch;
      i += 1;
    }
    fail("invalid JSON");
  }

  function parseNumber() {
    const start = i;
    if (src[i] === "-") i += 1;
    if (src[i] === "0") i += 1;
    else if (src[i] >= "1" && src[i] <= "9") {
      while (src[i] >= "0" && src[i] <= "9") i += 1;
    } else fail("invalid JSON");
    let integer = true;
    if (src[i] === ".") {
      integer = false;
      i += 1;
      if (!(src[i] >= "0" && src[i] <= "9")) fail("invalid JSON");
      while (src[i] >= "0" && src[i] <= "9") i += 1;
    }
    if (src[i] === "e" || src[i] === "E") {
      integer = false;
      i += 1;
      if (src[i] === "+" || src[i] === "-") i += 1;
      if (!(src[i] >= "0" && src[i] <= "9")) fail("invalid JSON");
      while (src[i] >= "0" && src[i] <= "9") i += 1;
    }
    const raw = src.slice(start, i);
    const value = Number(raw);
    if (!Number.isFinite(value)) fail("invalid JSON");
    if (integersOnly && !integer) fail("expected integer JSON numbers");
    return value;
  }

  const value = parseValue();
  i = skipWs(src, i);
  if (i !== src.length) fail("invalid JSON");
  return value;
}

export function normalStreamEnd(row) {
  const reason = row?.finishReason ?? row?.finish_reason ?? null;
  if (reason !== "stop") {
    return { valid: false, error: `non-normal finish reason: ${JSON.stringify(reason)}` };
  }
  if (row?.streamDoneMarker !== true && row?.stream_done_marker !== true) {
    return { valid: false, error: "stream ended without a [DONE] marker" };
  }
  return null;
}

export function validateVisibleOutput(row) {
  const output = String(row?.output ?? row?.answer ?? "");
  if (!output.trim()) return { valid: false, error: "no visible answer" };
  return normalStreamEnd(row) || { valid: true };
}

export function validateStructuredOutput(output, spec) {
  if (!spec) return { valid: false, error: "expected 50 exact integer pairs" };
  try {
    const data = parseJsonUnique(String(output ?? ""), { integersOnly: true });
    if (
      Array.isArray(data) &&
      data.length === 50 &&
      data.every((obj, index) => {
        const n = spec.start + index;
        return (
          obj &&
          typeof obj === "object" &&
          !Array.isArray(obj) &&
          Object.keys(obj).length === 2 &&
          obj[spec.a] === n &&
          obj[spec.b] === n * n &&
          Number.isInteger(obj[spec.a]) &&
          Number.isInteger(obj[spec.b])
        );
      })
    ) {
      return { valid: true };
    }
  } catch {
    /* fall through */
  }
  return { valid: false, error: "expected 50 exact integer pairs" };
}

export function gateRigmarkSample(row, spec) {
  if (!spec) return validateVisibleOutput(row);
  const failure = normalStreamEnd(row);
  if (failure) return failure;
  return validateStructuredOutput(row?.output ?? row?.answer ?? "", spec);
}

export function median(values) {
  const ordered = [...values].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!ordered.length) return null;
  const mid = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
}

export function summariseRates(values) {
  const ordered = [...values].filter((n) => Number.isFinite(n));
  if (!ordered.length) return { median: null, minimum: null, maximum: null };
  return {
    median: round3(median(ordered)),
    minimum: round3(Math.min(...ordered)),
    maximum: round3(Math.max(...ordered)),
  };
}

export function round3(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

export function isProtocolReceiptCell({ temperature, thinking, effort, maxTokens = RIGMARK_DECODE_CAP }) {
  return (
    Number(temperature) === 0 &&
    thinking === true &&
    effort === "low" &&
    Number(maxTokens) === RIGMARK_DECODE_CAP
  );
}

/** @deprecated Protocol 5 used the same receipt settings. */
export function isProtocol5Cell(cell) {
  return isProtocolReceiptCell(cell);
}

/**
 * Cartesian sweep cells. Thinking-off ignores effort and stores effort "".
 * @param {{ lanes?: string[], thinkings?: boolean[], efforts?: string[], temperatures?: number[], maxTokens?: number }} selection
 */
export function rigmarkSweepCells(selection = {}) {
  const lanes = (selection.lanes || RIGMARK_LANES).filter((lane) => RIGMARK_LANES.includes(lane));
  const thinkings = [...new Set((selection.thinkings || [true]).map(Boolean))];
  const efforts = (selection.efforts || ["low"]).filter((effort) => RIGMARK_EFFORTS.includes(effort));
  const temperatures = (selection.temperatures || [0]).filter((temp) =>
    RIGMARK_TEMPERATURES.includes(temp)
  );
  if (!lanes.length) throw new Error("Select at least one lane (code, prose, or structured)");
  if (!thinkings.length) throw new Error("Select thinking on, thinking off, or both");
  if (!temperatures.length) throw new Error("Select at least one temperature (0, 0.2, 0.7, or 1.0)");
  if (thinkings.includes(true) && !efforts.length) {
    throw new Error("Select at least one reasoning effort while thinking is on");
  }
  const cells = [];
  for (const thinking of thinkings) {
    const cellEfforts = thinking ? efforts : [""];
    for (const effort of cellEfforts) {
      for (const temperature of temperatures) {
        cells.push({
          thinking,
          effort,
          temperature,
          lanes,
          receipt: isProtocolReceiptCell({ temperature, thinking, effort, maxTokens: selection.maxTokens }),
          protocol5: false,
        });
      }
    }
  }
  return cells;
}

export function rigmarkRequestCount(cells, laneCount = 3) {
  return (Array.isArray(cells) ? cells.length : 0) * laneCount * RIGMARK_DECODE_RUNS;
}

export function normalizeRigmarkLanes(raw) {
  if (!Array.isArray(raw) || !raw.length) return [...RIGMARK_LANES];
  const out = [];
  for (const lane of RIGMARK_LANES) {
    if (raw.map((item) => String(item).trim().toLowerCase()).includes(lane)) out.push(lane);
  }
  return out;
}
