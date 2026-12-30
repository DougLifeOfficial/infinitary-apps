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

/** The outcome of a continuation a pin stopped after the place had done part of the work: unknown, never "sent nothing". */
export function partlyStopped(
  ran: string | undefined,
  why: string,
  redact: (text: string) => string,
): { kind: "unknown"; why: string } | undefined {
  return ran ? { kind: "unknown", why: redact(namingRan({ text: why }, ran).text) } : undefined;
}

/** What `run` answers when a pin lands after the place did part of an action: redacted, and unknown to a click while that part stands. */
export function partlyRefused<T extends { text: string }>(
  late: T,
  ran: string | undefined,
  redact: (text: string) => string,
): { answer: T; unknown?: true } {
  const partly = namingRan(late, ran);
  const answer = { ...partly, text: redact(partly.text) };
  return partly === late ? { answer } : { answer, unknown: true };
}

/** An outcome's words after an earlier receipt joined them: a saved question's receipt is redacted again, since asks kept before receipts were redacted hold it verbatim. */
export function redactedWhy<T extends { kind: string }>(
  outcome: T,
  redact: (text: string) => string,
): T {
  return "why" in outcome && typeof outcome.why === "string"
    ? { ...outcome, why: redact(outcome.why) }
    : outcome;
}
