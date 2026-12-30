import type { YesRow } from "../yeses/integrationYeses";
import { type IntegrationActionSpec, requiredInputs } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";

export function yesRow(row: Row): YesRow {
  return { id: row.connection.id, ref: row.ref, actions: row.connection.actions };
}

/** One action as a list names it: its rule, and the inputs it requires when it has any. */
export function listedAction(spec: IntegrationActionSpec, rule: string): Record<string, unknown> {
  const required = requiredInputs(spec);
  return { name: spec.name, rule, ...(required.length > 0 ? { required } : {}) };
}

/** A refusal that lands after the place completed part of an action says so, and that only the rest was refused. */
export function namingRan<T extends { text: string }>(refusal: T, ran: string | undefined): T {
  // i18n-exempt: words served to the crew, which stay English
  return ran
    ? {
        ...refusal,
        text: `Partly run: ${ran} Only the rest was refused: ${refusal.text.replace(/^Not run:\s*/, "")}`,
      }
    : refusal;
}
