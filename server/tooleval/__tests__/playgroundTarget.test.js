import assert from "node:assert/strict";
import test from "node:test";
import { toolEvalPlaygroundOptions } from "../playgroundTarget.js";

const stubIo = {
  existsSync() {
    return false;
  },
  readdirSync() {
    return [];
  },
  statSync() {
    throw new Error("no fs");
  },
  readFileSync() {
    throw new Error("no fs");
  },
};

test("OpenCode Go Tool Eval options carry the gateway URL, model, key, and session header", async () => {
  const opts = await toolEvalPlaygroundOptions("opencode-go", "deepseek-v4.1-flash", {
    OPENCODE_GO_API_KEY: "go-teb-test",
    OPENCODE_GO_BASE_URL: "https://opencode.ai/inference/go",
  }, stubIo);
  assert.equal(opts["base-url"], "https://opencode.ai/inference/go");
  assert.equal(opts.model, "deepseek-v4.1-flash");
  assert.equal(opts["api-key"], "go-teb-test");
  assert.equal(opts["session-header"], "x-opencode-session");
  assert.ok(opts.header.includes("User-Agent=sparkdash/1.0"));
  assert.equal(opts.header.some((item) => item.toLowerCase().startsWith("x-opencode-session=")), false);
});

test("OpenRouter Tool Eval options carry the API root and title header", async () => {
  const opts = await toolEvalPlaygroundOptions("openrouter", "openai/gpt-4o-mini", {
    OPENROUTER_API_KEY: "or-teb-test",
    OPENROUTER_BASE_URL: "https://openrouter.ai/api",
  });
  assert.equal(opts["base-url"], "https://openrouter.ai/api");
  assert.equal(opts.model, "openai/gpt-4o-mini");
  assert.equal(opts["api-key"], "or-teb-test");
  assert.equal(opts["session-header"], undefined);
  assert.ok(opts.header.includes("X-Title=sparkDash"));
});

test("a missing hosted key is refused before Tool Eval starts", async () => {
  await assert.rejects(
    () => toolEvalPlaygroundOptions("opencode-go", "deepseek-v4.1-flash", {}, stubIo),
    (err) => err.status === 503 && /OpenCode/.test(err.message),
  );
});
