import { describe, expect, it, vi } from "vitest";
import { appendText } from "./streamPace";

describe("appendText", () => {
  it("appends only the characters that were not already shown", () => {
    const el = document.createElement("pre");
    const painted = appendText(el, 0, "hello");
    const text = el.firstChild as Text;
    const append = vi.spyOn(text, "appendData");
    expect(appendText(el, painted, "hello, world")).toBe(12);
    expect(append).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledWith(", world");
    expect(text.data).toBe("hello, world");
    expect(el.firstChild).toBe(text);
  });

  it("writes the whole string once when the node was replaced", () => {
    const el = document.createElement("pre");
    appendText(el, 0, "abc");
    el.textContent = "";
    const painted = appendText(el, 3, "abcdef");
    expect(painted).toBe(6);
    expect(el.textContent).toBe("abcdef");
    const text = el.firstChild as Text;
    const append = vi.spyOn(text, "appendData");
    expect(appendText(el, painted, "abcdefgh")).toBe(8);
    expect(append).toHaveBeenCalledWith("gh");
  });
});
