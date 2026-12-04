import { describe, expect, it } from "vitest";
import {
  selectedCopyRequest,
  weekCopyRows,
  type CopyPreview,
} from "./week-copy";

describe("calendar copy preview", () => {
  const preview: CopyPreview = {
    source_week: "2026-12-28",
    destination_week: "2027-01-04",
    source: [
      {
        id: "mon",
        day: "2026-12-28",
        kind: "rest",
        routine_id: null,
        notes: "Pausa",
        revision: 1,
      },
      {
        id: "sun",
        day: "2027-01-03",
        kind: "cardio",
        routine_id: null,
        notes: null,
        revision: 2,
      },
    ],
    destination: [
      {
        id: "occupied",
        day: "2027-01-04",
        kind: "cardio",
        routine_id: null,
        notes: null,
        revision: 4,
      },
    ],
  };
  it("maps the same weekdays across a year boundary and does not include unselected days", () => {
    const rows = weekCopyRows(preview);
    expect(rows[0].destinationDay).toBe("2027-01-04");
    expect(rows[6].destinationDay).toBe("2027-01-10");
    const body = selectedCopyRequest(
      preview,
      { mon: "skip", sun: "copy" },
      "operation",
    );
    expect(body.days).toEqual([
      {
        source_id: "sun",
        source_revision: 2,
        destination_id: null,
        destination_revision: 0,
      },
    ]);
  });
  it("carries the exact destination identity and revision only when replacing was chosen", () => {
    expect(
      selectedCopyRequest(preview, { mon: "replace", sun: "skip" }, "operation")
        .days,
    ).toEqual([
      {
        source_id: "mon",
        source_revision: 1,
        destination_id: "occupied",
        destination_revision: 4,
      },
    ]);
    expect(preview.destination[0].revision).toBe(4);
  });
});
