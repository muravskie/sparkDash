import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "sparkdash-rigmark-"));
process.env.RIGMARK_BENCH_HISTORY_PATH = path.join(fixtureDir, "history.json");
process.env.RIGMARK_BENCH_ACTIVE_PATH = path.join(fixtureDir, "active.json");

const { RigMarkBenchManager, rigmarkAttemptBodies } = await import("../RigMarkBench.js");
const { rigmarkCases } = await import("../../../src/shared/rigmarkProtocol.js");

after(() => fs.rmSync(fixtureDir, { recursive: true, force: true }));

async function until(predicate, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "timed out waiting for RigMark job");
    await delay(25);
  }
}

function structuredAnswer(prompt) {
  const match = /integer fields (\w+) and (\w+), where \1 runs from (\d+) through/.exec(prompt);
  assert.ok(match, prompt);
  const [, a, b, startRaw] = match;
  const start = Number(startRaw);
  return JSON.stringify(Array.from({ length: 50 }, (_, i) => {
    const n = start + i;
    return { [a]: n, [b]: n * n };
  }));
}

async function engine(t, { rejectTopLevelEffort = false } = {}) {
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ data: [{ id: "fixture", owned_by: "vllm" }] }));
    }
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404);
      return res.end();
    }
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    bodies.push(body);
    if (rejectTopLevelEffort && body.reasoning_effort) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "unknown field reasoning_effort" }));
    }
    const prompt = body.messages?.find((m) => m.role === "user")?.content || "";
    const answer = prompt.includes("JSON array containing 50 objects")
      ? structuredAnswer(prompt)
      : "Visible Protocol 6 answer.";
    if (body.stream === false) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        choices: [{ message: { content: answer }, finish_reason: "stop" }],
        usage: { prompt_tokens: 40, completion_tokens: 24 },
      }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(0, 12) } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(12) } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 24 } })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { port: server.address().port, bodies };
}

test("Protocol 6 thinking-on effort uses top-level reasoning_effort first", () => {
  const attempts = rigmarkAttemptBodies("fixture", "Request nonce: abc\n\nhello", {
    temperature: 0,
    thinking: true,
    effort: "low",
  });
  assert.equal(attempts[0].wiring, "protocol-effort");
  assert.equal(attempts[0].body.reasoning_effort, "low");
  assert.equal(attempts[0].body.temperature, 0);
  assert.equal(attempts[0].body.seed, 20260905);
  assert.equal(attempts[0].body.max_tokens, 8192);
  assert.equal(attempts[0].body.min_tokens, undefined);
  assert.equal(attempts[0].body.ignore_eos, undefined);
  assert.equal(attempts[0].body.messages[0].role, "system");
});

test("thinking off sends disable flags and no effort", () => {
  const attempts = rigmarkAttemptBodies("fixture", "hello", {
    temperature: 0.7,
    thinking: false,
    effort: "",
  });
  assert.equal(attempts[0].body.chat_template_kwargs.enable_thinking, false);
  assert.equal(attempts[0].body.reasoning_effort, undefined);
});

test("a Protocol 6 receipt runs fifteen varied samples, then matched generation", async (t) => {
  const mock = await engine(t);
  const manager = new RigMarkBenchManager({
    historyPath: path.join(fixtureDir, "run-history.json"),
    activePath: path.join(fixtureDir, "run-active.json"),
  });
  const started = manager.start({
    sparkId: "rigmark-run",
    lanIp: "127.0.0.1",
    port: mock.port,
    modelId: "fixture",
    trial: "sparkdash-fixture-trial",
  });
  await until(() => manager.getJob(started.benchId)?.status !== "running", 30_000);
  const job = manager.getJob(started.benchId);
  assert.equal(job.status, "completed");
  assert.equal(job.config.protocol, 6);
  assert.equal(job.config.trial, "sparkdash-fixture-trial");
  assert.equal(job.results.length, 1);
  assert.equal(job.results[0].receipt, true);
  assert.equal(job.results[0].samples.length, 15);
  assert.equal(job.results[0].lanes.code.gate.passed, 5);
  assert.equal(job.results[0].lanes.prose.gate.passed, 5);
  assert.equal(job.results[0].lanes.structured.gate.passed, 5);
  const prompts = job.results[0].samples.map((sample) => sample.prompt);
  assert.deepEqual(prompts, rigmarkCases("sparkdash-fixture-trial").map((item) => item.prompt));
  assert.equal(mock.bodies[0].reasoning_effort, "low");
  assert.equal(mock.bodies[0].max_tokens, 8192);
  assert.equal(mock.bodies.filter((body) => body.stream !== false).every((body) => body.ignore_eos == null && body.min_tokens == null), true);
  assert.equal(job.generation.probe, "visible-v2");
  assert.equal(job.generation.readiness["1"].paired, 8);
  assert.equal(job.generation.readiness["4"].paired, 8);
  assert.equal(mock.bodies.filter((body) => body.stream === false).length, 48);
  assert.equal(mock.bodies.filter((body) => body.stream === false).every((body) => body.chat_template_kwargs?.enable_thinking === false), true);
});

test("a selected max-token cap is sent on every request and is not a Protocol 6 receipt", async (t) => {
  const mock = await engine(t);
  const manager = new RigMarkBenchManager({
    historyPath: path.join(fixtureDir, "cap-history.json"),
    activePath: path.join(fixtureDir, "cap-active.json"),
  });
  const started = manager.start({
    sparkId: "rigmark-cap",
    lanIp: "127.0.0.1",
    port: mock.port,
    modelId: "fixture",
    trial: "sparkdash-fixture-trial",
    lanes: ["prose"],
    maxTokens: 4096,
    contextLength: 32768,
  });
  await until(() => manager.getJob(started.benchId)?.status !== "running");
  const job = manager.getJob(started.benchId);
  assert.equal(job.status, "completed");
  assert.equal(job.config.maxTokens, 4096);
  assert.equal(job.results[0].receipt, false);
  assert.equal(job.generation, null);
  assert.equal(mock.bodies.every((body) => body.max_tokens === 4096), true);
});

test("a cap above the model output room is rejected", () => {
  const manager = new RigMarkBenchManager({
    historyPath: path.join(fixtureDir, "cap-reject-history.json"),
    activePath: path.join(fixtureDir, "cap-reject-active.json"),
  });
  assert.throws(
    () => manager.start({
      sparkId: "rigmark-cap-reject",
      lanIp: "127.0.0.1",
      port: 9,
      modelId: "fixture",
      maxTokens: 16384,
      contextLength: 8192,
    }),
    /exceeds/
  );
});

test("thinking on and off reuse the same trial tasks", async (t) => {
  const mock = await engine(t);
  const manager = new RigMarkBenchManager({
    historyPath: path.join(fixtureDir, "sweep-history.json"),
    activePath: path.join(fixtureDir, "sweep-active.json"),
  });
  const started = manager.start({
    sparkId: "rigmark-sweep",
    lanIp: "127.0.0.1",
    port: mock.port,
    modelId: "fixture",
    trial: "sparkdash-fixture-trial",
    lanes: ["code"],
    thinkings: [true, false],
    efforts: ["low"],
    temperatures: [0],
  });
  await until(() => manager.getJob(started.benchId)?.status !== "running");
  const job = manager.getJob(started.benchId);
  assert.equal(job.status, "completed");
  assert.equal(job.results.length, 2);
  assert.deepEqual(
    job.results[0].samples.map((sample) => sample.prompt),
    job.results[1].samples.map((sample) => sample.prompt)
  );
  assert.equal(job.results[1].thinking, false);
  assert.equal(mock.bodies.some((body) => body.chat_template_kwargs?.enable_thinking === false), true);
});

test("a rejected top-level effort falls back and is recorded on the sample", async (t) => {
  const mock = await engine(t, { rejectTopLevelEffort: true });
  const manager = new RigMarkBenchManager({
    historyPath: path.join(fixtureDir, "flag-history.json"),
    activePath: path.join(fixtureDir, "flag-active.json"),
  });
  const started = manager.start({
    sparkId: "rigmark-flags",
    lanIp: "127.0.0.1",
    port: mock.port,
    modelId: "fixture",
    trial: "sparkdash-fixture-trial",
    lanes: ["prose"],
    thinkings: [true],
    efforts: ["low"],
    temperatures: [0],
  });
  await until(() => manager.getJob(started.benchId)?.status !== "running");
  const job = manager.getJob(started.benchId);
  assert.equal(job.status, "completed");
  assert.equal(job.results[0].samples[0].flagStatus, "fallback");
  assert.match(job.results[0].samples[0].flagRejections[0].error, /HTTP 400/);
  assert.equal(job.results[0].samples[0].wiring, "kwargs-effort");
  assert.equal(job.results[0].lanes.prose.flagRejected, true);
});
