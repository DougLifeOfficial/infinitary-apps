import { z } from "zod";

/**
 * Why a call over a task's channel is not proven to come from that task's own
 * program (docs/axi-commands.md, "Who called a task's command"). The channel gives only
 * `unsupported` today, since no reading of who called is trusted; the other
 * reasons are for a reading that is. Only `proven` names a task.
 */
export const UNPROVEN_REASONS = ["another-task", "no-task", "unreadable", "unsupported"] as const;
export type UnprovenReason = (typeof UNPROVEN_REASONS)[number];

/**
 * Whether a call came from the task its key names. The key file alone names a
 * task and is never an authenticated identity (docs/secrets.md); this is the
 * stronger fact, which no call has yet.
 */
export type CallerProof =
  | { status: "proven"; taskId: string }
  | { status: "unproven"; reason: UnprovenReason };

/**
 * The proof as a computer that runs work sends it with
 * `inf:work:use-integration`. The task it names is only a check: the home
 * names the task from its own record of the placed conversation and takes the
 * proof only when the computer named that same task (`proofFromWire`).
 */
export const callerProofWire = z.discriminatedUnion("status", [
  z.object({ status: z.literal("proven"), taskId: z.string() }),
  z.object({ status: z.literal("unproven"), reason: z.enum(UNPROVEN_REASONS) }),
]);
export type CallerProofWire = z.infer<typeof callerProofWire>;

export function proofToWire(proof: CallerProof): CallerProofWire {
  return proof.status === "proven"
    ? { status: "proven", taskId: proof.taskId }
    : { status: "unproven", reason: proof.reason };
}

/**
 * A proof counts for the task whose reach carried it and no other, whatever it
 * names: the one rule for a local channel's proof and a computer's.
 */
export function proofForTask(taskId: string, proof: CallerProof): CallerProof {
  return proof.status === "proven" && proof.taskId !== taskId
    ? { status: "unproven", reason: "another-task" }
    : proof;
}

/** The home's reading of a computer's proof for the task it placed there; no proof is an older computer's. */
export function proofFromWire(taskId: string, wire: CallerProofWire | undefined): CallerProof {
  if (!wire) return { status: "unproven", reason: "unsupported" };
  return proofForTask(taskId, wire);
}
