import * as m from "@shared/i18n/messages.generated";
import type { DirectRunSource } from "../tasks/directRunClaims";
import type { TaskService } from "../tasks/taskService";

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
