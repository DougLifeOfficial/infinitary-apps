import type { CallerProof } from "@shared/callerProof";
import type { IntegrationCaller } from "./binding";

/**
 * A task's crewmate as a caller, carrying the proof its channel read. A proof
 * counts for the task whose reach carried it and no other, whatever it names.
 */
export function taskCaller(taskId: string, proof?: CallerProof): IntegrationCaller {
  if (!proof) return { kind: "task", taskId };
  return proof.status === "proven" && proof.taskId !== taskId
    ? { kind: "task", taskId, proof: { status: "unproven", reason: "another-task" } }
    : { kind: "task", taskId, proof };
}
