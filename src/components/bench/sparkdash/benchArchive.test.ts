import { beforeEach, describe, expect, it } from "vitest";
import { archivedIds, isBenchArchived, resetBenchArchive, setBenchArchived, visibleArchived } from "./benchArchive";

describe("bench archive", () => {
  beforeEach(() => {
    localStorage.clear();
    resetBenchArchive();
  });

  it("hides archived rows until Show Archived is on", () => {
    setBenchArchived("campaign", "b", true);
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(visibleArchived(rows, archivedIds("campaign"), (row) => row.id, false).map((row) => row.id)).toEqual(["a", "c"]);
    expect(visibleArchived(rows, archivedIds("campaign"), (row) => row.id, true).map((row) => row.id)).toEqual(["a", "b", "c"]);
    expect(isBenchArchived("decode", "b")).toBe(false);
  });
});
