/**
 * In-memory playground turns. A phone can sleep and drop the browser stream;
 * the engine keeps generating, and the client reads the assembled reply on wake.
 */

const TURN_ID = /^[A-Za-z0-9._-]{8,80}$/;
const MAX_TURNS = 16;
const MAX_TURN_CHARS = 8 * 1024 * 1024;
const TTL_MS = 12 * 60 * 60 * 1000;

const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";

/** @type {Map<string, PlaygroundTurn>} */
const turns = new Map();

/**
 * @typedef {{
 *   id: string,
 *   type: "function",
 *   function: { name: string, arguments: string },
 * }} TurnToolCall
 *
 * @typedef {{
 *   id: string,
 *   sparkId: string,
 *   status: "running" | "completed" | "failed" | "cancelled",
 *   content: string,
 *   reasoning: string,
 *   toolCalls: TurnToolCall[],
 *   finish: string | null,
 *   usage: object | null,
 *   timings: object | null,
 *   metrics: object | null,
 *   error: string | null,
 *   createdAt: number,
 *   updatedAt: number,
 *   abort: AbortController,
 *   parser: SseParser,
 *   reducer: TurnReducer,
 * }} PlaygroundTurn
 */

class SseParser {
  constructor() {
    this.line = "";
    this.data = [];
    this.afterCR = false;
  }
  /** @param {string} text */
  feed(text) {
    const events = [];
    for (const c of text) {
      if (this.afterCR && c === "\n") {
        this.afterCR = false;
        continue;
      }
      this.afterCR = c === "\r";
      if (c !== "\r" && c !== "\n") {
        this.line += c;
        continue;
      }
      if (!this.line && this.data.length) {
        events.push({ data: this.data.join("\n") });
        this.data = [];
      } else if (this.line.startsWith("data:")) {
        this.data.push(this.line.slice(5).replace(/^ /, ""));
      }
      this.line = "";
    }
    return events;
  }
  finish() {
    if (this.line.startsWith("data:")) this.data.push(this.line.slice(5).replace(/^ /, ""));
    this.line = "";
    this.afterCR = false;
    if (!this.data.length) return [];
    const event = { data: this.data.join("\n") };
    this.data = [];
    return [event];
  }
}

function heldSuffix(text, tag) {
  const limit = Math.min(text.length, tag.length - 1);
  for (let size = limit; size > 0; size -= 1) {
    if (tag.startsWith(text.slice(text.length - size))) return size;
  }
  return 0;
}

class TurnReducer {
  constructor() {
    this.content = "";
    this.reasoning = "";
    this.toolCalls = [];
    this.finish = null;
    this.usage = null;
    this.timings = null;
    this.metrics = null;
    this.error = null;
    this.pending = "";
    this.tagged = "";
    this.field = "";
    this.inThink = false;
    this.calls = new Map();
  }
  /** @param {unknown} raw */
  feed(raw) {
    const chunk = raw && typeof raw === "object" ? raw : null;
    if (!chunk) return;
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    const delta = choice?.delta && typeof choice.delta === "object" ? choice.delta : null;
    const reasoning = delta?.reasoning_content || delta?.reasoning;
    if (typeof reasoning === "string" && reasoning) {
      this.field += reasoning;
      this.reasoning = this.field;
    }
    if (typeof delta?.content === "string" && delta.content) {
      this.pending += delta.content;
      this.drain(false);
    }
    if (Array.isArray(delta?.tool_calls)) {
      for (const call of delta.tool_calls) this.toolDelta(call);
    }
    const finish = choice?.finish_reason || chunk.finish_reason;
    if (typeof finish === "string" && finish) this.finish = finish;
    if (chunk.usage && typeof chunk.usage === "object") this.usage = chunk.usage;
    if (chunk.timings && typeof chunk.timings === "object") this.timings = { ...this.timings, ...chunk.timings };
    if (chunk.metrics && typeof chunk.metrics === "object") this.metrics = { ...this.metrics, ...chunk.metrics };
    if (chunk.error && typeof chunk.error === "object" && typeof chunk.error.message === "string") {
      this.error = chunk.error.message;
    }
  }
  end() {
    this.drain(true);
  }
  toolDelta(delta) {
    if (!delta || typeof delta !== "object") return;
    const index = typeof delta.index === "number" ? delta.index : this.calls.size;
    let call = this.calls.get(index);
    if (!call) {
      call = { id: delta.id ?? "", type: "function", function: { name: delta.function?.name ?? "", arguments: "" } };
      this.calls.set(index, call);
    } else {
      if (delta.id) call.id += delta.id;
      if (delta.function?.name) call.function.name += delta.function.name;
    }
    if (delta.function?.arguments) call.function.arguments += delta.function.arguments;
    this.toolCalls = [...this.calls.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]);
  }
  drain(final) {
    for (;;) {
      if (this.inThink) {
        const closeAt = this.pending.indexOf(THINK_CLOSE);
        if (closeAt < 0) {
          const hold = final ? 0 : heldSuffix(this.pending, THINK_CLOSE);
          this.tagged += this.pending.slice(0, this.pending.length - hold);
          this.pending = this.pending.slice(this.pending.length - hold);
          break;
        }
        this.tagged += this.pending.slice(0, closeAt);
        this.pending = this.pending.slice(closeAt + THINK_CLOSE.length).replace(/^\n{1,2}/, "");
        this.inThink = false;
      } else {
        const openAt = this.pending.indexOf(THINK_OPEN);
        if (openAt < 0) {
          const hold = final ? 0 : heldSuffix(this.pending, THINK_OPEN);
          this.emit(this.pending.slice(0, this.pending.length - hold));
          this.pending = this.pending.slice(this.pending.length - hold);
          break;
        }
        this.emit(this.pending.slice(0, openAt));
        this.pending = this.pending.slice(openAt + THINK_OPEN.length).replace(/^\n/, "");
        this.inThink = true;
      }
    }
    this.reasoning = this.field.length ? this.field : this.tagged;
  }
  emit(text) {
    if (text) this.content += text;
  }
  size() {
    return this.content.length + this.reasoning.length + JSON.stringify(this.toolCalls).length;
  }
}

function sweep(now = Date.now()) {
  for (const [id, turn] of turns) {
    if (turn.status !== "running" && now - turn.updatedAt > TTL_MS) turns.delete(id);
  }
  if (turns.size <= MAX_TURNS) return;
  const finished = [...turns.values()]
    .filter((turn) => turn.status !== "running")
    .sort((a, b) => a.updatedAt - b.updatedAt);
  while (turns.size > MAX_TURNS && finished.length) {
    const oldest = finished.shift();
    if (oldest) turns.delete(oldest.id);
  }
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function parseTurnId(value) {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return TURN_ID.test(id) ? id : null;
}

/**
 * @param {string} id
 * @param {string} sparkId
 * @returns {PlaygroundTurn}
 */
export function startTurn(id, sparkId) {
  sweep();
  const existing = turns.get(id);
  if (existing) {
    const err = new Error("That playground turn is already stored");
    err.status = 409;
    throw err;
  }
  if (turns.size >= MAX_TURNS) {
    const err = new Error("Too many playground turns are still cached");
    err.status = 429;
    throw err;
  }
  /** @type {PlaygroundTurn} */
  const turn = {
    id,
    sparkId,
    status: "running",
    content: "",
    reasoning: "",
    toolCalls: [],
    finish: null,
    usage: null,
    timings: null,
    metrics: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    abort: new AbortController(),
    parser: new SseParser(),
    reducer: new TurnReducer(),
  };
  turns.set(id, turn);
  return turn;
}

/**
 * @param {string} id
 * @returns {PlaygroundTurn | null}
 */
export function getTurn(id) {
  sweep();
  return turns.get(id) || null;
}

/**
 * @param {PlaygroundTurn} turn
 */
export function snapshotTurn(turn) {
  return {
    id: turn.id,
    sparkId: turn.sparkId,
    status: turn.status,
    content: turn.content,
    reasoning: turn.reasoning,
    toolCalls: turn.toolCalls,
    finish: turn.finish,
    usage: turn.usage,
    timings: turn.timings,
    metrics: turn.metrics,
    error: turn.error,
    createdAt: turn.createdAt,
    updatedAt: turn.updatedAt,
  };
}

/**
 * @param {PlaygroundTurn} turn
 */
function publish(turn) {
  const state = turn.reducer;
  turn.content = state.content;
  turn.reasoning = state.reasoning;
  turn.toolCalls = state.toolCalls;
  turn.finish = state.finish;
  turn.usage = state.usage;
  turn.timings = state.timings;
  turn.metrics = state.metrics;
  if (state.error) turn.error = state.error;
  turn.updatedAt = Date.now();
  if (state.size() > MAX_TURN_CHARS) {
    turn.error = "Response exceeded the 8 Mi-character display limit";
    turn.status = "failed";
    turn.abort.abort();
  }
}

/**
 * @param {PlaygroundTurn | null | undefined} turn
 * @param {unknown} chunk
 */
export function feedTurnChunk(turn, chunk) {
  if (!turn || turn.status !== "running") return;
  turn.reducer.feed(chunk);
  publish(turn);
}

/**
 * @param {PlaygroundTurn | null | undefined} turn
 * @param {Uint8Array | Buffer | string} bytes
 */
export function feedTurnBytes(turn, bytes) {
  if (!turn || turn.status !== "running") return;
  const text = typeof bytes === "string" ? bytes : Buffer.from(bytes).toString("utf8");
  for (const event of turn.parser.feed(text)) applyEvent(turn, event.data);
  publish(turn);
}

/**
 * @param {PlaygroundTurn} turn
 * @param {string} data
 */
function applyEvent(turn, data) {
  if (data === "[DONE]") return;
  try {
    turn.reducer.feed(JSON.parse(data));
  } catch {
    turn.reducer.error = "Malformed inference stream event";
  }
}

/**
 * @param {PlaygroundTurn | null | undefined} turn
 */
export function finishTurnStream(turn) {
  if (!turn || turn.status !== "running") return;
  for (const event of turn.parser.finish()) applyEvent(turn, event.data);
  turn.reducer.end();
  publish(turn);
  if (turn.abort.signal.aborted) {
    turn.status = turn.error ? "failed" : "cancelled";
    return;
  }
  if (turn.error) {
    turn.status = "failed";
    return;
  }
  if (turn.finish) {
    turn.status = "completed";
    return;
  }
  turn.status = "failed";
  turn.error = turn.error || "The stream ended before the model server reported that the reply was finished.";
}

/**
 * @param {PlaygroundTurn | null | undefined} turn
 * @param {string} message
 */
export function failTurn(turn, message) {
  if (!turn || turn.status !== "running") return;
  turn.reducer.end();
  publish(turn);
  turn.status = turn.abort.signal.aborted && !message ? "cancelled" : "failed";
  turn.error = message || turn.error || "Playground request failed";
  turn.updatedAt = Date.now();
}

/**
 * @param {string} id
 * @returns {PlaygroundTurn | null}
 */
export function stopTurn(id) {
  const turn = getTurn(id);
  if (!turn) return null;
  if (turn.status === "running") {
    turn.abort.abort();
    turn.status = "cancelled";
    turn.updatedAt = Date.now();
  }
  return turn;
}

/** Test helper. */
export function clearTurns() {
  for (const turn of turns.values()) turn.abort.abort();
  turns.clear();
}

/**
 * Write one SSE payload to the live browser when it is still connected.
 * @param {import("express").Response | null | undefined} res
 * @param {string} payload
 */
export function writeLiveSse(res, payload) {
  if (!res || res.writableEnded || res.destroyed) return;
  try {
    res.write(payload);
  } catch {
    /* the phone already left */
  }
}

/**
 * @param {import("express").Response | null | undefined} res
 */
export function endLiveSse(res) {
  if (!res || res.writableEnded || res.destroyed) return;
  try {
    res.end();
  } catch {
    /* the phone already left */
  }
}
