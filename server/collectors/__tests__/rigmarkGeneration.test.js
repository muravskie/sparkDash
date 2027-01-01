import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  rigmarkAnswerCases,
  rigmarkAnswerFamily,
  rigmarkGenerationNonce,
  rigmarkGenerationReadiness,
  rigmarkVisiblePrompts,
} from "../../../src/shared/rigmarkGeneration.js";

test("the same trial yields a stable Protocol 6 generation nonce and eight visible prompts", () => {
  const nonce = rigmarkGenerationNonce("sparkdash-fixture-trial");
  assert.equal(nonce, rigmarkGenerationNonce("sparkdash-fixture-trial"));
  assert.notEqual(nonce, rigmarkGenerationNonce("another-trial"));
  const prompts = rigmarkVisiblePrompts(nonce);
  assert.equal(prompts.length, 8);
  assert.equal(prompts[0].max_tokens, 64);
  assert.equal(prompts[4].max_tokens, 256);
  assert.equal(prompts[0].chat_template_kwargs.enable_thinking, false);
  assert.match(prompts[0].messages[0].content, /Give a long, detailed answer/);
  assert.match(prompts[4].messages[0].content, /record 0 /);
});

test("published answer families keep exact expected answers out of a different family", () => {
  assert.equal(rigmarkAnswerFamily("Qwen/Qwen4-35B-A3B"), "Qwen4-35B-A3B");
  assert.equal(rigmarkAnswerFamily("fixture"), null);
  const qwen = rigmarkAnswerCases("Qwen4-35B-A3B");
  assert.equal(qwen.length, 8);
  assert.equal(qwen[0].expected, "[15, 3, 48, 8]");
  assert.equal(qwen[0].request.reasoning_effort, "low");
  assert.match(qwen[6].request.messages[0].content, /top \(newest\) to bottom \(oldest\)/);
  const inkling = rigmarkAnswerCases("Inkling-2-Mini");
  assert.equal(inkling[0].request.chat_template_kwargs.reasoning_effort, "none");
});

test("visible-v2 readiness counts paired ordinary replies and four-client overlap", () => {
  const reply = (startS, endS) => ({
    text: "visible answer",
    reasoning: "",
    finish: "stop",
    startS,
    endS,
  });
  const serial = [reply(0, 1), reply(0, 1), reply(0, 1), reply(0, 1), reply(0, 1), reply(0, 1), reply(0, 1), reply(0, 1)];
  const four = [
    reply(0, 2), reply(0.1, 2), reply(0.2, 2), reply(0.3, 2),
    reply(0, 2), reply(0.1, 2), reply(0.2, 2), reply(0.3, 2),
  ];
  const checks = rigmarkGenerationReadiness({
    probe: "visible-v2",
    rows: [
      { width: 1, mode: "plain", responses: serial },
      { width: 1, mode: "plain", responses: serial },
      { width: 4, mode: "plain", responses: four },
      { width: 4, mode: "plain", responses: four },
    ],
  });
  assert.equal(checks["1"].paired, 8);
  assert.equal(checks["4"].paired, 8);
  assert.equal(checks["4"].overlap, true);
});
