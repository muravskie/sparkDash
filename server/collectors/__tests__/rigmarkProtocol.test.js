import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  gateRigmarkSample,
  parseJsonUnique,
  rigmarkCases,
  rigmarkNonce,
  rigmarkSweepCells,
  validateStructuredOutput,
} from "../../../src/shared/rigmarkProtocol.js";
import {
  defaultRigmarkMaxTokens,
  normalizeRigmarkMaxTokens,
  parseRigmarkContextLength,
  rigmarkMaxTokenChoices,
  rigmarkOutputCeiling,
} from "../../../src/shared/rigmarkLimits.js";

const FIXTURE_TRIAL = "sparkdash-fixture-trial";

const FIXTURE = [
  ["code", 1, "TTL cache with Get, Set and lazy expiry", 84, "c7e53ca2ae4b709a655c4690378828e2"],
  ["code", 2, "deduplication set with Seen and expiry", 72, "d177572e4e98d74f44f1a29d77652491"],
  ["code", 3, "rolling event counter with Add and Count over a fixed window", 72, "b6178e74bbb5fd33022f77dcb2784a89"],
  ["code", 4, "sliding window rate limiter with AllowN and Reset", 96, "836b7f831c606e1a158a57b3587ddd14"],
  ["code", 5, "retry budget with Consume and periodic replenishment", 90, "510be17a40b5535e740c59dce0b76f70"],
  ["prose", 1, "cache API results at the edge or scale the origin", 12, 56, "09de84e9af04dbc39586d1004d07c88c"],
  ["prose", 2, "use spot instances for batch jobs or reserve capacity", 17, 57, "06f1a22bbc2c600b442816c3d6f18c01"],
  ["prose", 3, "use managed databases or operate them internally", 12, 13, "5325742b3f232bc8c0ca2d89d557021f"],
  ["prose", 4, "build an observability stack or buy a hosted service", 7, 21, "d568393b1b9d2f482a8b3bcccbde7adc"],
  ["prose", 5, "replicate storage across regions or rely on backups", 14, 32, "dc15f71c0a0aea26bd9f5e53f5f808b5"],
  ["structured", 1, "side", "tiles", 6, "edd1410bb1b01e271828970a84f5e8a0"],
  ["structured", 2, "width", "cells", 20, "41e4a2718a8d7f8669a1e8bb25b64da7"],
  ["structured", 3, "size", "area", 27, "a5293caa3e189acc3c42bccd0b8d8280"],
  ["structured", 4, "rank", "score", 31, "2b485e4bb5f3fa673d45742b16d872ff"],
  ["structured", 5, "value", "squared", 44, "435906827edd090abbc6980ccbfc98b0"],
];

test("Protocol 6 trial sparkdash-fixture-trial matches the published generator", () => {
  const cases = rigmarkCases(FIXTURE_TRIAL);
  assert.equal(cases.length, 15);
  assert.equal(new Set(cases.map((item) => item.prompt)).size, 15);
  FIXTURE.forEach((row, index) => {
    const item = cases[index];
    assert.equal(item.kind, row[0]);
    assert.equal(item.run, row[1]);
    assert.equal(item.nonce, row[row.length - 1]);
    if (item.kind === "code") {
      assert.match(item.prompt, new RegExp(row[2]));
      assert.match(item.prompt, new RegExp(`boundary test at ${row[3]} seconds`));
    } else if (item.kind === "prose") {
      assert.match(item.prompt, new RegExp(row[2]));
      assert.match(item.prompt, new RegExp(`team of ${row[3]} engineers`));
      assert.match(item.prompt, new RegExp(`USD ${row[4]},000`));
    } else {
      assert.deepEqual(item.spec, { a: row[2], b: row[3], start: row[4] });
      assert.match(item.prompt, new RegExp(`${row[2]} runs from ${row[4]} through ${row[4] + 49}`));
    }
    assert.equal(item.userContent.startsWith(`Request nonce: ${item.nonce}\n\n`), true);
  });
});

test("the same trial is stable and a different trial changes the fifteen prompts", () => {
  const a = rigmarkCases(FIXTURE_TRIAL).map((item) => item.prompt);
  const b = rigmarkCases(FIXTURE_TRIAL).map((item) => item.prompt);
  const c = rigmarkCases("another-trial").map((item) => item.prompt);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test("RigMark nonces match the published comparison-id hash", () => {
  assert.equal(rigmarkNonce("sparkmodelbench-v1", "code", 1), "c7e53ca2ae4b709a655c4690378828e2");
});

test("code and prose gates require a visible answer, stop, and [DONE]", () => {
  const ok = { output: "package limiter", finishReason: "stop", streamDoneMarker: true };
  assert.deepEqual(gateRigmarkSample(ok, null), { valid: true });
  assert.equal(gateRigmarkSample({ ...ok, output: "   " }, null).valid, false);
  assert.equal(gateRigmarkSample({ ...ok, finishReason: "length" }, null).valid, false);
  assert.equal(gateRigmarkSample({ ...ok, streamDoneMarker: false }, null).valid, false);
});

test("structured gates require 50 exact integer pairs for the requested keys and start", () => {
  const spec = { a: "side", b: "tiles", start: 6 };
  const rows = Array.from({ length: 50 }, (_, i) => {
    const n = 6 + i;
    return { side: n, tiles: n * n };
  });
  const output = JSON.stringify(rows);
  const ok = { output, finishReason: "stop", streamDoneMarker: true };
  assert.deepEqual(gateRigmarkSample(ok, spec), { valid: true });
  assert.equal(validateStructuredOutput(JSON.stringify(rows.slice(1)), spec).valid, false);
  assert.equal(validateStructuredOutput(JSON.stringify(rows.map((row) => ({ index: row.side, square: row.tiles }))), spec).valid, false);
  assert.equal(validateStructuredOutput(`[\n${rows.map((row) => `{"side":${row.side}.0,"tiles":${row.tiles}}`).join(",")}\n]`, spec).valid, false);
  assert.throws(() => parseJsonUnique('{"side":1,"side":2}'), /duplicate JSON key/);
});

test("thinking on and off share a cartesian sweep, and thinking off drops effort", () => {
  const cells = rigmarkSweepCells({
    lanes: ["code", "prose", "structured"],
    thinkings: [true, false],
    efforts: ["low", "high"],
    temperatures: [0, 0.7],
  });
  assert.equal(cells.length, 6);
  assert.equal(cells.filter((cell) => cell.receipt).length, 1);
  assert.deepEqual(
    cells.filter((cell) => !cell.thinking).map((cell) => cell.effort),
    ["", ""]
  );
});

test("a cap other than 8,192 is a sweep cell, not a Protocol 6 receipt", () => {
  const cells = rigmarkSweepCells({
    lanes: ["code", "prose", "structured"],
    thinkings: [true],
    efforts: ["low"],
    temperatures: [0],
    maxTokens: 16384,
  });
  assert.equal(cells.length, 1);
  assert.equal(cells[0].receipt, false);
});

test("max-token choices default to 8,192 and stop at the model output room", () => {
  assert.equal(parseRigmarkContextLength("128k"), 131072);
  assert.equal(parseRigmarkContextLength("1m"), 1_048_576);
  assert.equal(defaultRigmarkMaxTokens(null), 8192);
  assert.equal(rigmarkOutputCeiling(1_048_576), 1_048_064);
  const unknown = rigmarkMaxTokenChoices(null);
  assert.equal(unknown.includes(8192), true);
  assert.equal(unknown.at(-1), 1_048_576);
  const local = rigmarkMaxTokenChoices(1_048_576);
  assert.equal(local.includes(8192), true);
  assert.equal(local.at(-1), 1_048_064);
  assert.equal(local.includes(1_048_576), false);
  assert.equal(defaultRigmarkMaxTokens(4096), 3584);
  assert.equal(normalizeRigmarkMaxTokens(undefined, 32768), 8192);
  assert.throws(() => normalizeRigmarkMaxTokens(16384, 8192), /exceeds/);
});
