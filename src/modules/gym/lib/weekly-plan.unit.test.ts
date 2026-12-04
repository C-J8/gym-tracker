import { describe, expect, it } from "vitest";
import {
  cacheAgendaWeek,
  isCalendarDay,
  matchedWorkouts,
  mondayOf,
  shiftDay,
  updateAgendaWorkout,
  weekDays,
  type AgendaWeek,
  type ScheduledDay,
} from "./weekly-plan";
import type { Variant, Workout } from "./workout";

const cardio = { id: "cardio", tracking: "cardio" } as Variant;
const plank = { id: "plank", tracking: "duration" } as Variant;
const day = {
  id: "plan",
  day: "2026-12-03",
  kind: "routine",
  routine_id: "routine",
  revision: 1,
  notes: null,
} as ScheduledDay;
const workout = {
  id: "actual",
  workout_date: day.day,
  status: "completed",
  source: "app",
  routine_snapshot: { routine_id: "routine" },
  content: { name: "A", exercises: [] },
  sets: [],
} as unknown as Workout;
const week: AgendaWeek = {
  week_start: "2026-11-30",
  days: [day],
  workouts: [workout],
};

describe("weekly workout planning", () => {
  it("uses Monday through Sunday without shifting dates at month or year boundaries", () => {
    expect(mondayOf("2026-12-03")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(weekDays("2026-12-03")).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ]);
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(isCalendarDay("2026-02-31")).toBe(false);
    expect(isCalendarDay("0000-01-01")).toBe(false);
  });
  it("completes a plan only for the correct date and routine, with no inferred completion on rest days", () => {
    expect(matchedWorkouts(day, [workout], [])).toHaveLength(1);
    expect(
      matchedWorkouts(
        day,
        [
          { ...workout, status: "cancelled" },
          {
            ...workout,
            id: "wrong",
            routine_snapshot: { routine_id: "other" },
          },
        ],
        [],
      ),
    ).toEqual([]);
    expect(
      matchedWorkouts({ ...day, day: "2026-12-04" }, [workout], []),
    ).toEqual([]);
    expect(
      matchedWorkouts(
        { ...day, kind: "rest", routine_id: null },
        [workout],
        [],
      ),
    ).toEqual([]);
  });
  it("reserves cardio without fabricating a workout, and never mistakes a plank for cardio", () => {
    const plan = { ...day, kind: "cardio", routine_id: null } as ScheduledDay;
    const timed = {
      ...workout,
      content: {
        name: "Cardio",
        exercises: [
          {
            variant_id: cardio.id,
            rest_seconds: 0,
            sets: [{ number: 1, seconds: 1200 }],
          },
        ],
      },
    };
    expect(matchedWorkouts(plan, [], [cardio])).toEqual([]);
    expect(matchedWorkouts(plan, [timed], [cardio])).toHaveLength(1);
    expect(
      matchedWorkouts(
        plan,
        [
          {
            ...timed,
            content: {
              ...timed.content,
              exercises: [
                { ...timed.content.exercises[0], variant_id: plank.id },
              ],
            },
          },
        ],
        [plank],
      ),
    ).toEqual([]);
  });
  it("updates cached completion after history edits and deletion while retaining other records", () => {
    expect(
      updateAgendaWorkout(
        { [week.week_start]: week },
        { ...workout, workout_date: "2026-12-08" },
        workout.id,
      )[week.week_start].workouts,
    ).toEqual([]);
    expect(
      updateAgendaWorkout(
        { [week.week_start]: week },
        { ...workout, status: "cancelled" },
        workout.id,
      )[week.week_start].workouts,
    ).toEqual([]);
    expect(
      updateAgendaWorkout({ [week.week_start]: week }, null, workout.id)[
        week.week_start
      ].workouts,
    ).toEqual([]);
    expect(week.workouts).toEqual([workout]);
    expect(Object.keys(cacheAgendaWeek({}, week))).toEqual([week.week_start]);
  });
});
