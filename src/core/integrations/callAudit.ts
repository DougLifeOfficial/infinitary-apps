import type { IntegrationApprovalChoice } from "@shared/integrations";
import type { IntegrationActionSpec, IntegrationAnswer, IntegrationCaller } from "./binding";
import type { IntegrationRow } from "./connectionNames";
import { gateOf, type RefusalGate } from "./refusalGate";
import type { IntegrationCallAudit } from "./serviceTypes";

export type CallApproval = IntegrationCallAudit["approval"];
export type CallOutcome = IntegrationCallAudit["outcome"];
/** Where a call ran: the connection it names, or the one an inside job placed it on. */
export type CallAt = { row: IntegrationRow; view: { name: string }; spec: IntegrationActionSpec };

/** One call as the audit stream records it (docs/audit-stream.md). */
export function callAudit(
  caller: { kind: IntegrationCallAudit["caller"] },
  at: CallAt,
  input: unknown,
  approval: CallApproval,
  outcome: CallOutcome,
  refusal?: IntegrationCallAudit["refusal"],
): IntegrationCallAudit {
  return {
    name: "integration.call",
    kind: at.row.binding.kind,
    connection: at.view.name,
    action: at.spec.name,
    effect: at.spec.effect,
    caller: caller.kind,
    // A refused call was let by nothing, whatever yes it reached the refusal under.
    approval: refusal ? "none" : approval,
    outcome,
    // A refusal names its gate, never the arguments: they are unchecked, or went unused.
    ...(refusal ? { refusal } : {}),
    input: refusal ? undefined : input,
  };
}

/** How a call that ran ended: a place's own question asks rather than runs. */
export function callOutcome(answer: IntegrationAnswer, unknown: true | undefined): CallOutcome {
  if (answer.confirm) return "asked";
  if (unknown) return "unknown";
  return answer.refused ? "refused" : "ran";
}

/**
 * How a call ended when a gate read after the provider's question may have stopped it:
 * a question the gate cancelled before any work ran is a refusal, one that follows work the provider already reported ran.
 */
export function stoppedOutcome(
  answer: IntegrationAnswer,
  stopped: IntegrationAnswer | undefined,
  unknown: true | undefined,
): CallOutcome {
  if (!stopped) return callOutcome(answer, unknown);
  return answer.confirm?.ran ? "ran" : "refused";
}

/** The captain's pick on an ask's card as the yes that let its call run. */
export function takenApproval(choice: IntegrationApprovalChoice): CallApproval {
  return choice === "always"
    ? "captain-always"
    : choice === "task"
      ? "captain-task"
      : "captain-once";
}

/**
 * A refusal the gates gave a call (docs/audit-stream.md): it goes on the stream
 * as refused with the gate that returned it, for the connection's known action
 * and with no input. An answer no gate returned, or an action the connection
 * does not have, records no event here.
 */
export function recordRefusal(
  audit: ((caller: IntegrationCaller, call: IntegrationCallAudit) => void) | undefined,
  names: { rowName(row: IntegrationRow): string },
): (
  caller: IntegrationCaller,
  row: IntegrationRow,
  action: string,
  answer: IntegrationAnswer | undefined,
) => IntegrationAnswer | undefined {
  return (caller, row, action, answer) => {
    const gate = gateOf(answer);
    const spec = row.connection.actions.find((entry) => entry.name === action);
    if (gate && spec) {
      const at = { row, view: { name: names.rowName(row) }, spec };
      audit?.(caller, callAudit(caller, at, undefined, "none", "refused", gate));
    }
    return answer;
  };
}

/** The first gate a binding's own waits found the call stopped by, read through the caller's `holds`. */
export function waitedGate() {
  let gate: RefusalGate | undefined;
  return {
    noticed: (answer: IntegrationAnswer) => {
      gate ??= gateOf(answer);
    },
    /** What a finished call's record names: only a refusal is blamed on a gate its wait found. */
    refusal: (
      outcome: CallOutcome,
      given?: RefusalGate,
      stopped?: IntegrationAnswer,
    ): RefusalGate | undefined =>
      outcome === "refused" ? (gateOf(stopped) ?? given ?? gate) : undefined,
  };
}

/**
 * The recorder of one call's steps: a call refused with no yes is recorded with
 * the gate that returned its answer, and no input.
 */
export function callAuditor(
  audit: ((caller: IntegrationCaller, call: IntegrationCallAudit) => void) | undefined,
  caller: IntegrationCaller,
  input: unknown,
) {
  return <T extends IntegrationAnswer>(
    answer: T,
    at: CallAt,
    approval: CallApproval,
    outcome: CallOutcome,
    refusal?: IntegrationCallAudit["refusal"],
  ): T => {
    const gate =
      refusal ?? (approval === "none" && outcome === "refused" ? gateOf(answer) : undefined);
    audit?.(caller, callAudit(caller, at, input, approval, outcome, gate));
    return answer;
  };
}
