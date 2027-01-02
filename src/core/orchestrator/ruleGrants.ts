import * as m from "@shared/i18n/messages.generated";
import type { DirectRunSource } from "../tasks/directRunClaims";
import type { TaskService } from "../tasks/taskService";

/** Whether a window save may give this connection for the rule's project. */
export type GivenFits = (connection: string, projectId: string | undefined) => string | undefined;

/**
 * End a rule's given connection on the tasks that hold it, in the same
 * write as the rule change. `write` is the rule's own store write.
 */
export type RuleGrantEnd = (
  ruleId: string,
  connection: string,
  why: string,
  write: () => void,
) => void;

/** The connection a window save stores. Omitted keeps the stored one; empty clears it. */
export function storedGiven(
  windowGiven: string | null | undefined,
  kept: { connection: string } | undefined,
): { connection: string } | undefined {
  if (windowGiven === undefined) return kept;
  return windowGiven ? { connection: windowGiven } : undefined;
}

/** Throw the save refusal when this connection may not be given. */
export function requireGivenFits(
  given: { connection: string },
  projectId: string | undefined,
  fits: GivenFits | undefined,
): void {
  const refusal = fits?.(given.connection, projectId);
  if (refusal) throw new Error(refusal);
}

/**
 * Write the rule. When the window changed or cleared a connection the rule
 * had given, end that grant in the same write.
 */
export function writeRuleGrant(
  previous: string | undefined,
  next: string | undefined,
  ruleId: string,
  end: RuleGrantEnd | undefined,
  why: string,
  write: () => void,
): void {
  if (previous && previous !== next && end) end(ruleId, previous, why, write);
  else write();
}

/** The give a rule's run uses: every action, from the rule, with the catalog reason. */
export type RuleRunGive = {
  give(input: {
    taskId: string;
    connection: string;
    actions: "all";
    by: "rule";
    why: string;
  }): unknown;
};

/**
 * Give the rule's connection to the one task this run claimed, inside the
 * filing write. A refusal rolls the reservation back and the caller still
 * keeps the task.
 */
export function giveClaimedRun(
  tasks: TaskService,
  reach: RuleRunGive | undefined,
  taskId: string,
  source: DirectRunSource,
): void {
  const connection = tasks.directRunClaims.givenConnection(source.ruleId);
  if (!connection || !reach) return;
  try {
    tasks.together(() => {
      const owner = tasks.ruleReachOwners.reserve(source.run, taskId, connection);
      if (owner?.state !== "held") return;
      reach.give({
        taskId,
        connection,
        actions: "all",
        by: "rule",
        why: m.timelineReachWhyRule(),
      });
    });
  } catch {
    // A give refusal rolls the reservation back; the task still starts.
  }
}
