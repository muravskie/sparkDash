import assert from "node:assert/strict";
import test from "node:test";
import { adaptProviderBody, benchHeaders, benchTransport } from "../../collectors/benchTransport.js";
import { resolveBenchProvider } from "../benchProvider.js";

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

test("openrouter bench target keeps the API path and the server key", async () => {
  const target = await resolveBenchProvider("openrouter", "openai/gpt-4o-mini", {
    OPENROUTER_API_KEY: "or-test",
    OPENROUTER_BASE_URL: "https://openrouter.ai/api",
  });
  assert.equal(target.baseUrl, "https://openrouter.ai/api");
  assert.equal(target.apiKey, "or-test");
  assert.equal(target.host, "openrouter.ai");
  assert.equal(target.providerChat, true);
  assert.equal(target.extraHeaders["X-Title"], "sparkDash");
});

test("a missing provider key is refused before a bench starts", async () => {
  await assert.rejects(
    () => resolveBenchProvider("openrouter", "openai/gpt-4o-mini", {}, stubIo),
    (err) => err.status === 503 && /OpenRouter API key/.test(err.message)
  );
});

test("opencode go chat models get a session header", async () => {
  const target = await resolveBenchProvider("opencode-go", "qwen3-coder", {
    OPENCODE_GO_API_KEY: "go-test",
    OPENCODE_GO_BASE_URL: "https://opencode.ai/inference/go",
  }, stubIo);
  assert.equal(target.baseUrl, "https://opencode.ai/inference/go");
  assert.equal(target.extraHeaders["User-Agent"], "sparkdash/1.0");
  assert.match(target.extraHeaders["x-opencode-session"], /^bench-/);
});

test("cli-only and non-chat models are not benched as chat completions", async () => {
  await assert.rejects(
    () => resolveBenchProvider("opencode", "some-model-free", { OPENCODE_GO_API_KEY: "go-test" }, stubIo),
    (err) => err.status === 400 && /CLI/.test(err.message)
  );
  await assert.rejects(
    () => resolveBenchProvider("opencode-go", "claude-haiku-5-5", { OPENCODE_GO_API_KEY: "go-test" }, stubIo),
    (err) => err.status === 400 && /chat-completions/.test(err.message)
  );
});

test("provider transport rewrites local template fields and adds headers", () => {
  benchTransport.run({ extraHeaders: { "User-Agent": "sparkdash/1.0" }, providerChat: true }, () => {
    const body = adaptProviderBody({
      model: "m",
      chat_template_kwargs: { reasoning_effort: "high", enable_thinking: true },
      thinking_budget: 32,
    });
    assert.equal(body.reasoning_effort, "high");
    assert.equal(body.chat_template_kwargs, undefined);
    assert.equal(body.thinking_budget, undefined);
    assert.equal(benchHeaders({ Accept: "application/json" })["User-Agent"], "sparkdash/1.0");
  });
  assert.equal(adaptProviderBody({ chat_template_kwargs: { reasoning_effort: "low" } }).chat_template_kwargs.reasoning_effort, "low");
});
