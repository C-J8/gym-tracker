import { shiftDay, type ScheduledDay } from "./weekly-plan";

export type CopyChoice = {
  source_id: string;
  source_revision: number;
  destination_id: string | null;
  destination_revision: number;
};
export type CopyWeekRequest = {
  id: string;
  source_week: string;
  destination_week: string;
  days: CopyChoice[];
};
export type CopyWeekResult = {
  week_start: string;
  copied_count: number;
  days: ScheduledDay[];
};
export type CopyAction = "skip" | "copy" | "replace";
export type CopyPreview = {
  source_week: string;
  destination_week: string;
  source: ScheduledDay[];
  destination: ScheduledDay[];
};
export const weekCopyKey = (owner: string, source: string) =>
  `gym:week-copy:v1:${owner}:${source}`;
export function weekCopyRows(preview: CopyPreview) {
  return Array.from({ length: 7 }, (_, offset) => ({
    sourceDay: shiftDay(preview.source_week, offset),
    destinationDay: shiftDay(preview.destination_week, offset),
    source: preview.source.find(
      (day) => day.day === shiftDay(preview.source_week, offset),
    ),
    destination: preview.destination.find(
      (day) => day.day === shiftDay(preview.destination_week, offset),
    ),
  }));
}
export function selectedCopyRequest(
  preview: CopyPreview,
  actions: Record<string, CopyAction>,
  id: string,
): CopyWeekRequest {
  return {
    id,
    source_week: preview.source_week,
    destination_week: preview.destination_week,
    days: weekCopyRows(preview)
      .filter(
        (row) =>
          row.source && ["copy", "replace"].includes(actions[row.source.id]),
      )
      .map((row) => ({
        source_id: row.source!.id,
        source_revision: row.source!.revision,
        destination_id:
          actions[row.source!.id] === "replace"
            ? row.destination?.id || null
            : null,
        destination_revision:
          actions[row.source!.id] === "replace"
            ? row.destination?.revision || 0
            : 0,
      })),
  };
}
