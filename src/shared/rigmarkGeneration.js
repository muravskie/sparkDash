/**
 * Protocol 6 matched ordinary generation: visible-v2 for most models, answers-v3
 * when the served family has a published answer bank.
 * Reimplemented from the published SparkModelBench Protocol 6 guide, not copied.
 */

import { createHash } from "node:crypto";

export const RIGMARK_GENERATION_PLAN = {
  groups: [1, 4],
  promptRows: [0, 768],
  outputs: [64, 256],
  topLogprobs: 5,
  repeats: 2,
};

export const RIGMARK_VISIBLE_PROBE = "visible-v2";
export const RIGMARK_ANSWERS_PROBE = "answers-v3";
export const RIGMARK_ANSWER_MAX_TOKENS = 3072;

export const RIGMARK_ANSWER_FAMILIES = /** @type {const} */ ([
  "Inkling-2-Mini",
  "Qwen4-35B-A3B",
  "NemoChonk-Nano-95B-A7B-Preview",
]);

const ANSWER_TASKS = [
  "Python list",
  "journal",
  "JSON escape",
  "ring buffer",
  "ordered lookup",
  "JSON lookup",
  "stack",
  "SQL",
];

function sha256Hex(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

/** Python json.dumps default separators, used so a trial yields the published challenge. */
export function pythonJsonDumps(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => pythonJsonDumps(item)).join(", ")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}: ${pythonJsonDumps(value[key])}`).join(", ")}}`;
  }
  throw new Error("unsupported JSON value");
}

export function rigmarkGenerationNonce(trial) {
  return sha256Hex(pythonJsonDumps(["protocol6", String(trial || "")])).slice(0, 32);
}

export function rigmarkAnswerFamily(modelId) {
  const id = String(modelId || "").toLowerCase();
  if (id.includes("inkling-2-mini")) return "Inkling-2-Mini";
  if (id.includes("qwen4-35b-a3b")) return "Qwen4-35B-A3B";
  if (id.includes("nemochonk-nano-95b-a7b")) return "NemoChonk-Nano-95B-A7B-Preview";
  return null;
}

export function rigmarkGenerationProbe(modelId) {
  return rigmarkAnswerFamily(modelId) ? RIGMARK_ANSWERS_PROBE : RIGMARK_VISIBLE_PROBE;
}

export function rigmarkGenerationRequestCount(modelId) {
  return rigmarkAnswerFamily(modelId) ? 32 : 48;
}

export function rigmarkGenerationWork(modelId) {
  if (rigmarkAnswerFamily(modelId)) return 32 * RIGMARK_ANSWER_MAX_TOKENS;
  return 2 * 3 * (4 * 64 + 4 * 256);
}

function visiblePrompt(nonce, rows, index, limit) {
  const seed = sha256Hex(pythonJsonDumps([nonce, rows, index]));
  const n = 31 + (Number.parseInt(seed.slice(0, 5), 16) % 400);
  const problem = [
    `Implement a bounded cache of ${n} keys in Python, with example tests.`,
    `Explain a replicated journal with ${n} clients. Include detailed failure examples.`,
    `Write a JSON array of records with consecutive ids starting at ${n} and squared values.`,
    `Write a C ring buffer of capacity ${n}, with comments and a usage example.`,
  ][index];
  let context = "";
  for (let j = 0; j < rows; j += 1) {
    context += `record ${j} ${sha256Hex(pythonJsonDumps([seed, j])).slice(0, 12)}\n`;
  }
  return {
    messages: [{
      role: "user",
      content: `Session ${seed.slice(0, 16)}\n${context}${problem} Give a long, detailed answer. Start immediately.`,
    }],
    temperature: 0,
    top_p: 1,
    max_tokens: limit,
    stream: false,
    chat_template_kwargs: { enable_thinking: false },
  };
}

/** Eight visible-v2 prompts: four short 64-token tasks, then four 768-record 256-token tasks. */
export function rigmarkVisiblePrompts(nonce) {
  const out = [];
  RIGMARK_GENERATION_PLAN.promptRows.forEach((rows, depth) => {
    const limit = RIGMARK_GENERATION_PLAN.outputs[depth];
    for (let index = 0; index < 4; index += 1) out.push(visiblePrompt(nonce, rows, index, limit));
  });
  return out;
}

function answerCode(size, task, index) {
  return sha256Hex(`${RIGMARK_ANSWERS_PROBE}/${size}/${task}/${index}`).slice(0, 6).toUpperCase();
}

function answerMode(family) {
  if (family === "Inkling-2-Mini") return { chat_template_kwargs: { reasoning_effort: "none" } };
  return { reasoning_effort: "low" };
}

/**
 * answers-v3 requests and expected visible answers for one published family.
 * @param {string} family
 */
export function rigmarkAnswerCases(family) {
  if (!RIGMARK_ANSWER_FAMILIES.includes(family)) {
    throw new Error("unsupported response model");
  }
  const mode = answerMode(family);
  const keys = [105, 382, 641];
  const out = [];
  for (const size of [0, 768]) {
    for (let task = 0; task < 4; task += 1) {
      const rows = size ? Array.from({ length: size }, (_, i) => i) : keys;
      let table = rows.map((i) => `${i}: ${answerCode(size, task, i)}\n`).join("");
      if (task === 2) table = rows.map((i) => `[key=${i}, value=${answerCode(size, task, i)}]\n`).join("");
      if (family === "NemoChonk-Nano-95B-A7B-Preview" && size && task === 3) {
        table = rows.map((i) => `${answerCode(size, task, i)} is the value for key ${i}.\n`).join("");
      }
      const a = answerCode(size, task, keys[0]);
      const b = answerCode(size, task, keys[1]);
      const c = answerCode(size, task, keys[2]);
      let question;
      let answer;
      let prompt;
      if (!size) {
        [question, answer] = [
          ["What does Python print?\nxs = [3, 7, 2, 4]\nprint([x*x - 1 for x in xs[::-1]])", "[15, 3, 48, 8]"],
          ["A journal commits entries 101 to 107 inclusive. A follower has committed through 104. List missing committed IDs in ascending order as a compact JSON array.", "[105,106,107]"],
          ['Encode an object with keys "label" and "active" in that order as compact JSON. The label is a string containing north, a double quote, then pier. Active is false.', '{"label":"north\\"pier","active":false}'],
          ["A C ring buffer of capacity 8 has its next write at index 6. Write five items. List indices written in order, separated by commas.", "6,7,0,1,2"],
        ][task];
        prompt = `${question} Output only the answer. No Markdown, extra spaces or explanation.`;
        if (family === "NemoChonk-Nano-95B-A7B-Preview" && task === 2) {
          prompt += " Escape the embedded quote with a backslash. Do not use Unicode escapes.";
        }
      } else {
        [question, answer] = [
          ["Return the values for keys 641, 105 and 382 in that order, separated by commas.", `${c},${a},${b}`],
          ['Write a JSON object mapping "east" to the value for 382 and "west" to the value for 641. Use that order and compact JSON without spaces.', `{"east":"${b}","west":"${c}"}`],
          ["A stack starts empty. Push the value for 105, push the value for 641, pop once, then push the value for 382. List its values from top to bottom separated by a slash.", `${b}/${a}`],
          ["Write one SQL statement using the value for 641 as the first string and the value for 382 as the second. Follow this exact format INSERT INTO jobs VALUES ('first','second');", `INSERT INTO jobs VALUES ('${c}','${b}');`],
        ][task];
        if (family === "Qwen4-35B-A3B" && task === 2) {
          question = question.replace("from top to bottom", "from top (newest) to bottom (oldest)");
        }
        prompt = `Each row maps an integer key to a case-sensitive string.\n${table}${question} Output only the answer. No Markdown, extra spaces or explanation.`;
      }
      out.push({
        task: ANSWER_TASKS[size ? task + 4 : task],
        expected: answer,
        request: {
          messages: [{ role: "user", content: prompt }],
          temperature: 0,
          top_p: 1,
          max_tokens: RIGMARK_ANSWER_MAX_TOKENS,
          stream: false,
          ...mode,
        },
      });
    }
  }
  return out;
}

export function visibleOrdinaryReply(row) {
  if (row?.error) return false;
  if (row?.finish !== "stop" && row?.finish !== "length") return false;
  if (typeof row?.text !== "string" || !row.text.trim()) return false;
  if (row.reasoning) return false;
  if (row.text.trimStart().startsWith("<think>")) return false;
  return true;
}

export function visibleAnswerReply(row) {
  if (row?.error) return false;
  if (row?.finish !== "stop") return false;
  if (typeof row?.text !== "string" || !row.text.trim()) return false;
  if (/<(?:\/?think|\|content_thinking\|)>/.test(row.text)) return false;
  return true;
}

export function generationOverlap(batch, width) {
  if (!Array.isArray(batch) || width <= 1) return true;
  for (let j = 0; j < batch.length; j += width) {
    const group = batch.slice(j, j + width);
    if (group.length < width) return false;
    const latestStart = Math.max(...group.map((item) => Number(item.startS)));
    const earliestEnd = Math.min(...group.map((item) => Number(item.endS)));
    if (!(latestStart < earliestEnd)) return false;
  }
  return true;
}

function pairCount(first, second, usable) {
  let paired = 0;
  for (let i = 0; i < first.length; i += 1) {
    if (usable(first[i]) && usable(second[i])) paired += 1;
  }
  return paired;
}

/**
 * Candidate readiness for each load. Traces are optional on visible-v2.
 * @param {{ probe: string, rows: Array<{ width: number, mode: string, responses: object[] }> }} generation
 */
export function rigmarkGenerationReadiness(generation) {
  const answers = generation?.probe === RIGMARK_ANSWERS_PROBE;
  const usable = answers ? visibleAnswerReply : visibleOrdinaryReply;
  const checks = {};
  for (const width of RIGMARK_GENERATION_PLAN.groups) {
    const plains = (generation?.rows || []).filter((row) => row.width === width && row.mode === "plain");
    const first = plains[0]?.responses || [];
    const second = plains[1]?.responses || [];
    const paired = first.length && second.length ? pairCount(first, second, usable) : 0;
    const expected = first.length || 8;
    let exact = 0;
    if (answers) {
      for (let i = 0; i < first.length; i += 1) {
        if (first[i]?.exact && second[i]?.exact) exact += 1;
      }
    }
    checks[String(width)] = {
      paired,
      expected,
      exact: answers ? exact : null,
      overlap: width === 1 || (generationOverlap(first, width) && generationOverlap(second, width)),
      reasoning: [...first, ...second].filter((item) => item?.reasoning || String(item?.text || "").trimStart().startsWith("<think>")).length,
    };
  }
  return checks;
}

export function rigmarkGenerationReady(checks) {
  return Object.values(checks || {}).some((check) => check.paired === check.expected && check.overlap);
}
