/**
 * Basalt publishes one JSON document at /metrics. Live tok/s is null while idle.
 * The expert-slot arrays in that document are not rates and must not be retained.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { LlmProbe } from "../LlmProbe.js";

test("basalt live tok/s fills the generation gauge and idle reports zero", () => {
  const probe = new LlmProbe({ lanIp: "127.0.0.1" }, 8000);
  probe._applyBasaltMetrics({
    engine: { version: "0.6.2", max_context: 262144 },
    live: {
      state: "generating",
      phase: "decode",
      tok_s: 174.66,
      prefill_tok_s_mean: null,
      slots: { total: 8, active: 1, queue_depth: 0 },
      queued: 2,
    },
    experts_map: new Array(10240).fill(0),
  });
  assert.equal(probe.generationTps, 174.66);
  assert.equal(probe.generationTpsSource, "window");
  assert.equal(probe.decodeActive, true);
  assert.equal(probe.prefillTps, 0);
  assert.equal(probe.prefillActive, false);
  assert.equal(probe.slotsTotal, 8);
  assert.equal(probe.slotsActive, 1);
  assert.equal(probe.requestsRunning, 1);
  assert.equal(probe.requestsWaiting, 2);
  assert.equal(probe.contextLength, 262144);
  assert.equal(probe.engineVersion, "0.6.2");
  assert.equal(probe.experts_map, undefined);

  probe._applyBasaltMetrics({
    engine: { version: "0.6.2", max_context: 262144 },
    live: { state: "idle", phase: null, tok_s: null, prefill_tok_s_mean: null, slots: { total: 8, active: 0 }, queued: 0 },
  });
  assert.equal(probe.generationTps, 0);
  assert.equal(probe.decodeActive, false);
  assert.equal(probe.slotsActive, 0);
});

test("basalt prefill rate is separate from decode", () => {
  const probe = new LlmProbe({ lanIp: "127.0.0.1" }, 8000);
  probe._applyBasaltMetrics({
    live: { state: "reading", phase: "prefill", tok_s: null, prefill_tok_s_mean: 812.5, slots: { total: 8, active: 1 } },
  });
  assert.equal(probe.generationTps, 0);
  assert.equal(probe.prefillTps, 812.5);
  assert.equal(probe.prefillActive, true);
  assert.equal(probe.decodeActive, false);
});

test("owned_by basalt classifies without probing other engines", async () => {
  const probe = new LlmProbe({ lanIp: "127.0.0.1" }, 8000);
  assert.equal(await probe._classifyOpenAIBackend("basalt"), "basalt");
});
