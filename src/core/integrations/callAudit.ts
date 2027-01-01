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
 * reason (docs/audit-stream.md). It records the connection's known action and
 * no input. An action the connection does not have matches nothing here, so
 * this records no event for it. `answer` is what a check before the place
 * found; only one that Use on itself still refuses is recorded, so a refusal
 * the task's reach gives alone stays off.
 */
export function recordUseOn(
  useOn: { refused(caller: IntegrationCaller, row: IntegrationRow): IntegrationAnswer | undefined },
  audit: ((caller: IntegrationCaller, call: IntegrationCallAudit) => void) | undefined,
  names: { rowName(row: IntegrationRow): string },
): (
  caller: IntegrationCaller,
  row: IntegrationRow,
  action: string,
  answer: IntegrationAnswer | undefined,
) => IntegrationAnswer | undefined {
  return (caller, row, action, answer) => {
    const spec = row.connection.actions.find((entry) => entry.name === action);
    if (answer && spec && useOn.refused(caller, row)) {
      const at = { row, view: { name: names.rowName(row) }, spec };
      audit?.(caller, callAudit(caller, at, undefined, "none", "refused", "use-on"));
    }
    return answer;
  };
}

/**
 * The caller a binding reads while it waits on its own, told whether a wait
 * found Use on's limit: that call's record then names Use on, with no input.
 */
export function noticingUseOn(
  caller: IntegrationCaller,
  useOn: { refused(caller: IntegrationCaller, row: IntegrationRow): IntegrationAnswer | undefined },
  row: IntegrationRow,
): {
  caller: IntegrationCaller;
  /** The refusal a call's record names: the one it was given, else Use on's where a wait found it. */
  refusal: (given: "use-on" | undefined) => "use-on" | undefined;
} {
  let found = false;
  if (caller.kind !== "task" || !caller.holds) return { caller, refusal: (given) => given };
  const holds = caller.holds;
  return {
    caller: {
      ...caller,
      holds: () => {
        const why = holds();
        if (why !== undefined && useOn.refused(caller, row)) found = true;
        return why;
      },
    },
    refusal: (given) => given ?? (found ? "use-on" : undefined),
  };
}

/**
 * The recorder of one call's steps: a call refused with no yes, after a wait, by a limit Use on gained meanwhile
 * is recorded as Use on's refusal with no input, whichever later check found it.
 */
export function callAuditor(
  audit: ((caller: IntegrationCaller, call: IntegrationCallAudit) => void) | undefined,
  useOn: { refused(caller: IntegrationCaller, row: IntegrationRow): IntegrationAnswer | undefined },
  caller: IntegrationCaller,
  input: unknown,
) {
  return <T>(
    answer: T,
    at: CallAt,
    approval: CallApproval,
    outcome: CallOutcome,
    refusal?: IntegrationCallAudit["refusal"],
  ): T => {
    const gate =
      refusal ??
      (approval === "none" && outcome === "refused" && useOn.refused(caller, at.row)
        ? "use-on"
        : undefined);
    audit?.(caller, callAudit(caller, at, input, approval, outcome, gate));
    return answer;
  };
}
