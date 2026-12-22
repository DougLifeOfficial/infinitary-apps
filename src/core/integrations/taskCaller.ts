import { type CallerProof, proofForTask } from "@shared/callerProof";
import type { IntegrationCaller } from "./binding";

/** A task's crewmate as a caller, carrying the proof its channel read; no proof leaves no `proof` field. */
export function taskCaller(taskId: string, proof?: CallerProof): IntegrationCaller {
  return proof
    ? { kind: "task", taskId, proof: proofForTask(taskId, proof) }
    : { kind: "task", taskId };
}
