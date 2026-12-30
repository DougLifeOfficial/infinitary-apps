import type { IntegrationApprovalChoice } from "@shared/integrations";
import type { IntegrationActionSpec, IntegrationAnswer, IntegrationCaller } from "./binding";
import type { IntegrationRow } from "./connectionNames";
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
    // A Use on refusal names its gate, never the arguments: they are unchecked, or went unused.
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

/** The captain's pick on an ask's card as the yes that let its call run. */
export function takenApproval(choice: IntegrationApprovalChoice): CallApproval {
  return choice === "always"
    ? "captain-always"
    : choice === "task"
      ? "captain-task"
      : "captain-once";
}

/**
 * Use on's refusal of a call, which goes on the stream as refused with its
 * reason (docs/audit-stream.md). It records no input. A call naming an action
 * the connection does not have is not recorded: it is no call of the connection,
 * and like every other refusal before a rule's decision it stays off the stream.
 */
export function refusedByUseOn(
  gate: { refused(caller: IntegrationCaller, row: IntegrationRow): IntegrationAnswer | undefined },
  audit: ((caller: IntegrationCaller, call: IntegrationCallAudit) => void) | undefined,
  names: { rowName(row: IntegrationRow): string },
): (
  caller: IntegrationCaller,
  row: IntegrationRow,
  action: string,
) => IntegrationAnswer | undefined {
  return (caller, row, action) => {
    const outside = gate.refused(caller, row);
    const spec = row.connection.actions.find((entry) => entry.name === action);
    if (outside && spec) {
      const at = { row, view: { name: names.rowName(row) }, spec };
      audit?.(caller, callAudit(caller, at, undefined, "none", "refused", "use-on"));
    }
    return outside;
  };
}
