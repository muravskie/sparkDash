import { test } from "node:test";
import assert from "node:assert/strict";
import { outputBudget } from "../passthrough.js";

test("vLLM tokenize carries both the prompt count and the context window", () => {
  assert.deepEqual(outputBudget({ count: 12, max_model_len: 40960 }, null, "m"), { prompt: 12, context: 40960 });
});

test("Tandem tokenize count uses the model card window", () => {
  const models = { data: [{ id: "qwen3.8-27b-exl3-6.0", tandem: { context_length: 262144 } }] };
  assert.deepEqual(
    outputBudget({ tokens: 11, parts: { messages: 11 } }, models, "qwen3.8-27b-exl3-6.0"),
    { prompt: 11, context: 262144 }
  );
});

test("a tokenize body without a count is not a budget", () => {
  assert.equal(outputBudget({ error: { message: "no route /tokenize" } }, { data: [] }, "m"), null);
});
