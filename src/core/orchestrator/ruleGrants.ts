import type { SaidPart } from "@shared/i18n/said";
import { said } from "@shared/i18n/said";
import type { TaskReachEntry } from "@shared/taskReach";
import { IntegrationRefusal } from "../integrations/serviceTypes";
import { RULE_TIMELINE_WHY } from "../integrations/taskReach";
import type { DirectRunSource } from "../tasks/directRunClaims";
import type { TaskService } from "../tasks/taskService";

/** A save may give this connection, under the reference the check found, or it may not. */
export type GivenFit = { connection: string } | { refusal: string };

/** Whether a window save may give this connection for the rule's project. */
export type GivenFits = (connection: string, projectId: string | undefined) => GivenFit;

/**
 * The rule's reasons, saved as facts and worded where the timeline is shown.
 * The entry keeps the English beside the fact.
 */
export const RULE_WHY = {
  ...RULE_TIMELINE_WHY,
  blocked: { m: "timelineReachWhyRuleBlocked" } as SaidPart,
} as const;

/**
 * End a rule's given connection on the tasks that hold it, in the same
 * write as the rule change. `write` is the rule's own store write.
 */
export type RuleGrantEnd = (
  ruleId: string,
  connection: string,
  why: string | SaidPart,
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

/**
 * The reference a save stores, or a throw of the refusal. With no check, the
 * string is kept as sent.
 */
export function requireGivenFits(
  given: { connection: string },
  projectId: string | undefined,
  fits: GivenFits | undefined,
): string {
  if (!fits) return given.connection;
  const found = fits(given.connection, projectId);
  if ("refusal" in found) throw new Error(found.refusal);
  return found.connection;
}

/**
 * The connection a save stores: a window value becomes the reference the
 * check found; an omitted value stays, and is checked again when the project
 * changed.
 */
export function givenForSave(
  windowGiven: string | null | undefined,
  kept: { connection: string } | undefined,
  projectId: string | undefined,
  projectChanged: boolean,
  fits: GivenFits | undefined,
): { connection: string } | undefined {
  if (windowGiven)
    return { connection: requireGivenFits({ connection: windowGiven }, projectId, fits) };
  const given = storedGiven(windowGiven, kept);
  if (given && projectChanged) requireGivenFits(given, projectId, fits);
  return given;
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
  why: string | SaidPart,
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
    why: string | SaidPart;
  }): unknown;
};

/**
 * Give the rule's connection to the one task this run claimed, inside the
 * filing write. A refusal rolls the reservation back and the task still
 * starts; its reason is noted. Any other error is left to the filing write.
 */
export function giveClaimedRun(
  tasks: TaskService,
  reach: RuleRunGive | undefined,
  taskId: string,
  source: DirectRunSource,
): void {
  const connection = tasks.directRunClaims.givenConnection(source.ruleId);
  if (!connection || !reach) return;
  let missed: string | SaidPart | undefined;
  try {
    tasks.together(() => {
      const owner = tasks.ruleReachOwners.reserve(source.run, taskId, connection);
      if (owner?.state !== "held") {
        missed = RULE_WHY.blocked;
        return;
      }
      reach.give({
        taskId,
        connection,
        actions: "all",
        by: "rule",
        why: RULE_WHY.gave,
      });
    });
  } catch (error) {
    if (!(error instanceof IntegrationRefusal)) throw error;
    missed = error.message;
  }
  if (missed)
    tasks.note(taskId, typeof missed === "string" ? missed : said("timelineReachWhyRuleBlocked"), {
      news: false,
      feed: true,
      actor: "host",
    });
}

/** Drop a rule's entries in its write, and clean their asks only after that write commits. */
export function endRuleGrant(
  tasks: Pick<TaskService, "atomic" | "ruleReachOwners">,
  reach: {
    dropEntry(taskId: string, connection: string, by: "rule"): TaskReachEntry | undefined;
    release(taskId: string, entry: TaskReachEntry, by: "rule", why: string | SaidPart): void;
  },
  ruleId: string,
  connection: string,
  why: string | SaidPart,
  write: () => void,
): void {
  const released: { taskId: string; entry: TaskReachEntry }[] = [];
  tasks.atomic(
    () => {
      write();
      for (const owner of tasks.ruleReachOwners.heldFor(ruleId)) {
        if (owner.connection !== connection) continue;
        const entry = reach.dropEntry(owner.taskId, connection, "rule");
        if (entry) released.push({ taskId: owner.taskId, entry });
      }
    },
    () => {
      for (const { taskId, entry } of released) reach.release(taskId, entry, "rule", why);
    },
  );
}
