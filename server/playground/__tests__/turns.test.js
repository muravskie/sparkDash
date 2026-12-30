import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clearTurns,
  feedTurnBytes,
  finishTurnStream,
  getTurn,
  parseTurnId,
  snapshotTurn,
  startTurn,
  stopTurn,
} from "../turns.js";

test("playground turn ids are bounded tokens", () => {
  assert.equal(parseTurnId("turn-live-stream-1"), "turn-live-stream-1");
  assert.equal(parseTurnId("short"), null);
  assert.equal(parseTurnId("bad id"), null);
});

test("a cached turn assembles reasoning, answer, and finish from SSE", () => {
  clearTurns();
  const turn = startTurn("turn-assemble-1", "s1");
  feedTurnBytes(turn, 'data: {"choices":[{"delta":{"reasoning":"plan"}}]}\n\n');
  feedTurnBytes(turn, 'data: {"choices":[{"delta":{"content":"<think>hidden</think>Hello"},"finish_reason":"stop"}],"usage":{"completion_tokens":3}}\n\n');
  feedTurnBytes(turn, "data: [DONE]\n\n");
  finishTurnStream(turn);
  const snap = snapshotTurn(getTurn("turn-assemble-1"));
  assert.equal(snap.status, "completed");
  assert.equal(snap.reasoning, "plan");
  assert.equal(snap.content, "Hello");
  assert.equal(snap.finish, "stop");
  assert.equal(snap.usage.completion_tokens, 3);
  clearTurns();
});

test("stop marks a running turn cancelled", () => {
  clearTurns();
  startTurn("turn-stop-1", "s1");
  const stopped = stopTurn("turn-stop-1");
  assert.equal(stopped.status, "cancelled");
  assert.equal(stopped.abort.signal.aborted, true);
  clearTurns();
});
