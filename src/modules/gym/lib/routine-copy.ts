import type { Routine } from "./workout";

export function routineCopy(source: Routine, id: string): Routine {
  const content = structuredClone(source.content);
  content.name = `${Array.from(content.name).slice(0, 112).join("")} (cópia)`;
  for (const exercise of content.exercises)
    for (const set of exercise.sets) delete set.done;
  return { id, revision: 0, content };
}
