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
