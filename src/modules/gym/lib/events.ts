export const eventThemes = {
  custom: "Personalizado",
  pr: "Semana de PR",
  light: "Semana leve",
  cardio: "Cardio",
};
export type EventBody = {
  group_id: string | null;
  title: string;
  description: string | null;
  theme: keyof typeof eventThemes;
  starts_on: string;
  ends_on: string;
  goal_type: "days" | "cardio_minutes" | null;
  goal_target: number | null;
};
export type TrainingEvent = EventBody & {
  id: string;
  revision: number;
  can_edit: boolean;
  participating: boolean;
  status: "planned" | "active" | "finished";
};
export type EventDetail = TrainingEvent & {
  progress: {
    id: string;
    display_name: string;
    rank: number;
    value: number;
    reached: boolean;
  }[];
};
export type EventDraft = EventBody & {
  id: string;
  revision: number;
  original: string;
  target: string;
};
export function eventKey(body: EventBody): string {
  return JSON.stringify([
    body.group_id,
    body.title.trim(),
    body.description?.trim() || null,
    body.theme,
    body.starts_on,
    body.ends_on,
    body.goal_type,
    body.goal_target,
  ]);
}
export function goalUnit(
  body: Pick<EventBody, "goal_type" | "theme">,
  quantity?: number,
) {
  return body.goal_type === "cardio_minutes"
    ? "min de cardio"
    : body.theme === "cardio"
      ? quantity === 1
        ? "dia com cardio"
        : "dias com cardio"
      : quantity === 1
        ? "dia de treino"
        : "dias de treino";
}
export const eventDraftKey = (owner: string, target: string) =>
  `gym:event:v1:${owner}:${target}`;
