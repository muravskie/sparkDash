import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { render } from "../../../testing/render";
import { resetBenchArchive } from "./benchArchive";
import { HistoryTable } from "./pageParts";
import type { HistoryRow } from "./historyRows";

const rows: HistoryRow[] = [
  { id: "a", startedAt: 1, status: "completed", label: "first", model: "m", headline: "1", detail: "" },
  { id: "b", startedAt: 2, status: "completed", label: "second", model: "m", headline: "2", detail: "" },
];

describe("HistoryTable archive", () => {
  beforeEach(() => {
    localStorage.clear();
    resetBenchArchive();
  });

  it("hides an archived run until Show Archived is on", () => {
    const { container } = render(
      <HistoryTable rows={rows} activeId={null} labelHeader="Run" onView={() => {}} busy={false} archiveKind="decode" />,
    );
    const boxes = [...container.querySelectorAll(".bp-archive input")] as HTMLInputElement[];
    expect(boxes).toHaveLength(2);
    act(() => { boxes[0].click(); });
    expect(container.textContent).not.toContain("first");
    expect(container.textContent).toContain("second");

    const shown = render(
      <HistoryTable rows={rows} activeId={null} labelHeader="Run" onView={() => {}} busy={false} archiveKind="decode" showArchived />,
    );
    expect(shown.container.textContent).toContain("first");
    expect(shown.container.textContent).toContain("second");
  });
});
