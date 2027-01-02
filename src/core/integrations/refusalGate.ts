import type { IntegrationAnswer } from "./binding";

/** The gate that refused a call, as the audit stream names it (`integration.refusal`, docs/audit-stream.md). */
export type RefusalGate = "use-on" | "task-reach";

// Kept beside the answer, never in it, so the words and shape a caller reads stay as each gate wrote them.
const gates = new WeakMap<IntegrationAnswer, RefusalGate>();

/** The answer a gate refused with, remembering which gate it was. */
export function refusedBy(gate: RefusalGate, answer: IntegrationAnswer): IntegrationAnswer {
  gates.set(answer, gate);
  return answer;
}

/** The gate that returned this answer itself; undefined for any other answer, or a copy of one. */
export function gateOf(answer: IntegrationAnswer | undefined): RefusalGate | undefined {
  return answer ? gates.get(answer) : undefined;
}
