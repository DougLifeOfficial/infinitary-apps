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
  const complete =
    from === input.head ||
    (since && since.from === from && since.ancestor && since.pathCount === since.paths.length);
  const paths = from === input.head ? [] : (since?.paths ?? []);
  const byId = new Map(input.personas.map((persona) => [persona.id, persona]));
  const coverage = new Map(
    previous.filter(({ id }) => byId.has(id)).map((entry) => [entry.id, entry]),
  );
  if (!complete)
    return {
      read: input.personas.filter(
        ({ id, when }) =>
          coverage.has(id) ||
          additional.has(id) ||
          !when.changes ||
          input.checklist.some(fileNameMatcher(when.changes)),
      ),
      carry: [],
    };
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
  return { read, carry: previous.filter(({ id }) => byId.has(id) && !readIds.has(id)) };
}
