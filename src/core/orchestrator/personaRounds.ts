import { fileNameMatcher } from "@shared/fileNamePatterns";
import type { ValidationReview } from "@shared/liveValidation";
import type { ServedPersona } from "@shared/runbooks";
import type { SinceRead } from "@shared/work";

/** An earlier round's coverage stays on its reviewed version unless this round must read it again. */
export function personaRound(input: {
  head: string;
  personas: readonly ServedPersona[];
  checklist: readonly string[];
  additional?: readonly string[];
  previous?: Pick<ValidationReview, "head" | "personaCoverage">;
  since?: SinceRead;
}): { read: ServedPersona[]; carry: NonNullable<ValidationReview["personaCoverage"]> } {
  const previous = input.previous?.personaCoverage ?? [];
  const additional = new Set(input.additional ?? []);
  for (const id of additional)
    if (!input.personas.some((persona) => persona.id === id))
      throw new Error(`Persona ${id} is unavailable for rereview.`);
  if (!input.previous) {
    return {
      read: input.personas.filter(
        ({ id, when }) =>
          additional.has(id) ||
          !when.changes ||
          input.checklist.some(fileNameMatcher(when.changes)),
      ),
      carry: [],
    };
  }
  const from = input.previous?.head;
  const since = input.since;
  if (
    from !== input.head &&
    (!since || since.from !== from || !since.ancestor || since.pathCount !== since.paths.length)
  )
    throw new Error("The changed paths since the previous persona review are unavailable.");
  const paths = from === input.head ? [] : (since?.paths ?? []);
  const byId = new Map(input.personas.map((persona) => [persona.id, persona]));
  for (const entry of previous) {
    if (!byId.has(entry.id)) throw new Error(`Persona ${entry.id} is unavailable for rereview.`);
  }
  const coverage = new Map(previous.map((entry) => [entry.id, entry]));
  const read = input.personas.filter((persona) => {
    const old = coverage.get(persona.id);
    if (old && (old.state !== "clear" || old.textRevision !== persona.hash)) return true;
    if (
      !old &&
      (additional.has(persona.id) ||
        !persona.when.changes ||
        input.checklist.some(fileNameMatcher(persona.when.changes)))
    )
      return true;
    return (
      paths.length > 0 &&
      (!persona.when.changes || paths.some(fileNameMatcher(persona.when.changes)))
    );
  });
  const readIds = new Set(read.map(({ id }) => id));
  return { read, carry: previous.filter(({ id }) => !readIds.has(id)) };
}
