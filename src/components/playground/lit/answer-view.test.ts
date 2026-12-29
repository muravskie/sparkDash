import { afterEach, describe, expect, it, vi } from "vitest";
import "./answer-view";
import type { AnswerView } from "./answer-view";

afterEach(() => {
  document.querySelector("spark-answer-view")?.remove();
});

describe("streaming answer view", () => {
  it("appends only the new stream text while the reply is open", async () => {
    const view = document.createElement("spark-answer-view") as AnswerView;
    view.streaming = true;
    view.content = "Hello";
    document.body.append(view);
    await view.updateComplete;
    const text = view.querySelector(".stream-text")?.firstChild as Text;
    const append = vi.spyOn(text, "appendData");
    view.content = "Hello, there";
    await view.updateComplete;
    expect(append).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledWith(", there");
    expect(text.data).toBe("Hello, there");
    expect(view.querySelector(".markdown-content")).toBeNull();
  });

  it("keeps text painted by the parent when the bound content stays empty", async () => {
    const view = document.createElement("spark-answer-view") as AnswerView;
    view.streaming = true;
    view.content = "";
    document.body.append(view);
    await view.updateComplete;
    view.paint("Hello");
    const text = view.querySelector(".stream-text")?.firstChild as Text;
    const append = vi.spyOn(text, "appendData");
    view.content = "";
    await view.updateComplete;
    expect(text.data).toBe("Hello");
    view.paint("Hello, there");
    expect(append).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledWith(", there");
    expect(text.data).toBe("Hello, there");
  });

  it("parses markdown once the reply finishes", async () => {
    const view = document.createElement("spark-answer-view") as AnswerView;
    view.streaming = true;
    view.content = "Hello";
    document.body.append(view);
    await view.updateComplete;
    view.content = "**Hello**";
    view.streaming = false;
    await view.updateComplete;
    expect(view.querySelector(".stream-text")).toBeNull();
    expect(view.querySelector(".markdown-content strong")?.textContent).toBe("Hello");
  });
});
