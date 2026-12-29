import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentWithinLimits, messageFromParts, messageTitle, messagesForHistory, promptLabelFromMessage, readAttachment, requestForHistory, wireMessageContent } from "./attachments";
import { importChatRequest } from "./import";
import { parseConversations } from "./conversations";
import { defaults } from "./types";
import { parseReplayRuns } from "./replays";
import { buildRequest } from "./request";
import "./view";
import type { Playground } from "./view";

const png = "data:image/png;base64,aGk=";

describe("playground attachments", () => {
  it("sends images as image parts and text files as prompt text", () => {
    const content = wireMessageContent({
      content: "Look",
      attachments: [
        { name: "shot.png", mediaType: "image/png", bytes: 2, kind: "image", url: png },
        { name: "notes.md", mediaType: "text/plain", bytes: 5, kind: "text", text: "hello" },
        { name: "notes.pdf", mediaType: "application/pdf", bytes: 1, kind: "file", url: "data:application/pdf;base64,QQ==" },
      ],
    });
    expect(content).toEqual([
      { type: "text", text: "Look" },
      { type: "image_url", image_url: { url: png } },
      { type: "text", text: "File notes.md:\nhello" },
      { type: "file", file: { filename: "notes.pdf", file_data: "data:application/pdf;base64,QQ==" } },
    ]);
    const body = buildRequest(defaults(), [{ role: "user", content: "", attachments: [
      { name: "shot.png", mediaType: "image/png", bytes: 2, kind: "image", url: png },
    ] }]);
    expect(body.messages).toEqual([{ role: "user", content: [{ type: "image_url", image_url: { url: png } }] }]);
  });

  it("leaves image bytes out of saved history and keeps text files", () => {
    const png = "data:image/png;base64,aGk=";
    const saved = messagesForHistory([{
      role: "user", content: "Look",
      attachments: [
        { name: "shot.png", mediaType: "image/png", bytes: 2, kind: "image", url: png },
        { name: "notes.md", mediaType: "text/plain", bytes: 5, kind: "text", text: "hello" },
      ],
    }]);
    expect(saved[0].attachments?.[0]).toEqual({ name: "shot.png", mediaType: "image/png", bytes: 2, kind: "image", omitted: true });
    expect(JSON.stringify(saved)).not.toContain("aGk=");
    expect(saved[0].attachments?.[1].text).toBe("hello");
    expect(wireMessageContent(saved[0])).toEqual([
      { type: "text", text: "Look" },
      { type: "text", text: "File notes.md:\nhello" },
    ]);
    const replay = requestForHistory({ messages: [{ role: "user", content: [
      { type: "text", text: "Look" },
      { type: "image_url", image_url: { url: png } },
    ] }] });
    expect(JSON.stringify(replay)).not.toContain("aGk=");
    const restored = parseConversations(JSON.stringify([{
      id: "c1", modelId: "m", title: "Look", createdAt: 1, updatedAt: 2,
      messages: saved, setup: defaults(),
    }]));
    expect(restored[0].messages[0].attachments?.[0].omitted).toBe(true);
  });

  it("keeps plain text messages as strings", () => {
    expect(wireMessageContent({ content: "Hello" })).toBe("Hello");
  });

  it("uses the attached filename when the prompt text is empty", () => {
    expect(messageTitle({
      content: "",
      attachments: [{ name: "2D_Genetic_algorithm.md", mediaType: "text/plain", bytes: 8, kind: "text", text: "print(1)" }],
    })).toBe("2D_Genetic_algorithm.md");
    expect(promptLabelFromMessage(null, [{ type: "file", file: { filename: "notes.pdf", file_data: "data:application/pdf;base64,QQ==" } }])).toBe("notes.pdf");
  });

  it("reads a text file and an image file", async () => {
    const notes = new File(["alpha"], "notes.md", { type: "text/markdown" });
    await expect(readAttachment(notes)).resolves.toMatchObject({ name: "notes.md", kind: "text", text: "alpha" });
    const image = new File([Uint8Array.from([1, 2, 3])], "shot.png", { type: "image/png" });
    const read = await readAttachment(image);
    expect(read.kind).toBe("image");
    expect(read.url).toMatch(/^data:image\/png;base64,/);
    await expect(readAttachment(new File([new Uint8Array(1_500_001)], "big.bin"))).resolves.toMatchObject({ name: "big.bin", kind: "file", bytes: 1_500_001 });
  });

  it("rejects a ninth file and accepts a large file", () => {
    const file = { name: "a.txt", mediaType: "text/plain", bytes: 1, kind: "text" as const, text: "a" };
    expect(attachmentWithinLimits(Array.from({ length: 8 }, () => file), file)).toMatch(/8 files/);
    expect(attachmentWithinLimits([], { ...file, bytes: 20_000_000 })).toBeNull();
  });

  it("imports content parts and restores them from history", () => {
    const imported = importChatRequest(JSON.stringify({
      messages: [{ role: "user", content: [
        { type: "text", text: "See" },
        { type: "image_url", image_url: { url: "https://cdn.example/shot.png" } },
        { type: "file", file: { filename: "plain.txt", file_data: "data:text/plain;base64,aGk=" } },
      ] }],
    }));
    expect(imported.messages[0].content).toBe("See");
    expect(imported.messages[0].attachments?.map(file => file.kind)).toEqual(["image", "text"]);
    expect(imported.messages[0].attachments?.[1].text).toBe("hi");
    const stored = parseConversations(JSON.stringify([{
      id: "c1", modelId: "m", title: "See", createdAt: 1, updatedAt: 2,
      messages: imported.messages, setup: defaults(),
    }]));
    expect(stored[0].messages[0].attachments).toHaveLength(2);
    expect(parseConversations(JSON.stringify([{
      id: "c1", modelId: "m", title: "x", createdAt: 1, updatedAt: 2,
      messages: [{ role: "user", content: "x", attachments: [{ kind: "image" }] }], setup: defaults(),
    }]))).toEqual([]);
  });

  it("accepts a replay whose user content is an attachment list", () => {
    const runs = parseReplayRuns(JSON.stringify([{
      id: "r1", modelId: "m", conversationId: "c", at: 1, user: "", system: "", temperature: "", top_p: "",
      max_tokens: 2048, thinkingEnabled: null, effortLabel: "Default", status: "ready",
      request: { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: png } }] }] },
    }]));
    expect(runs).toHaveLength(1);
  });

  it("rejects a remote page disguised as an image", () => {
    expect(() => messageFromParts([{ type: "image_url", image_url: { url: "javascript:alert(1)" } }], "Message 1")).toThrow(/https URL/);
  });
});

describe("playground composer attachments", () => {
  afterEach(() => {
    document.querySelector("spark-playground")?.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("attaches a dropped image and sends it with the prompt", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
        status: 200, headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "local-model", name: "Local", healthy: true, engine: "vllm" };
    document.body.append(page);
    await page.updateComplete;
    const file = new File([Uint8Array.from([1, 2, 3])], "shot.png", { type: "image/png" });
    const input = page.querySelector<HTMLInputElement>("#chat-files")!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(page.textContent).toContain("shot.png"));
    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "What is this?";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    const sent = bodies[0] as { messages: { content: { type: string; image_url?: { url: string }; text?: string }[] }[] };
    expect(sent.messages[0].content[0]).toEqual({ type: "text", text: "What is this?" });
    expect(sent.messages[0].content[1].type).toBe("image_url");
    expect(sent.messages[0].content[1].image_url?.url).toMatch(/^data:image\/png;base64,/);
    expect(page.textContent).toContain("shot.png");
  });

  it("shows an engine refusal instead of an interrupted reply", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: { message: "this server was started without image input (--vision), so it cannot read images" },
    }), { status: 400, headers: { "Content-Type": "application/json" } })));
    const page = document.createElement("spark-playground") as Playground;
    page.sparkId = "local";
    page.llmPort = 9;
    page.model = { id: "local-model", name: "Local", healthy: true, engine: "basalt" };
    document.body.append(page);
    await page.updateComplete;
    const prompt = page.querySelector<HTMLTextAreaElement>("#chat-prompt")!;
    prompt.value = "Describe the image";
    prompt.dispatchEvent(new Event("input"));
    await page.updateComplete;
    page.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(page.textContent).toContain("Images were not accepted"));
    expect(page.textContent).toContain("Image input is not enabled");
    expect(page.textContent).toContain("without image input");
    expect(page.textContent).toContain("HTTP");
    expect(page.textContent).toContain("400");
    expect(page.textContent?.toLowerCase()).not.toContain("interrupted");
    expect(page.textContent).toContain("Describe the image");
    const note = page.querySelector(".chat-message.user .request-failure");
    expect(note?.textContent).toContain("Images were not accepted");
  });
});
