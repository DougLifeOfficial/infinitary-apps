import { z } from "zod";

/**
 * A task's connections (docs/integrations.md, "Only tasks given it"): inside
 * a connection's Use on, a connection the captain marked `Only tasks given
 * it` serves only the tasks that hold an entry for it. An entry names the
 * connection by its reference and the actions given: every one, the reads, or
 * actions by name, each bound to what the tool says it does (`actionSignature`).
 */

export const TASK_REACH_MAX_ENTRIES = 24;
export const TASK_REACH_MAX_NAMED = 64;

export const taskReachActionsSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  z.strictObject({ kind: z.literal("reads") }),
  z.strictObject({
    kind: z.literal("named"),
    actions: z
      .array(z.strictObject({ name: z.string().min(1).max(200), signature: z.string().max(4000) }))
      .min(1)
      .max(TASK_REACH_MAX_NAMED),
  }),
]);
export type TaskReachActions = z.infer<typeof taskReachActionsSchema>;

/** Who gave an entry: the first mate from the task's brief, the captain on a card, a plan the captain approved, or an Automation rule's setting. */
export const taskReachByValues = ["firstmate", "captain", "plan", "rule"] as const;
export type TaskReachBy = (typeof taskReachByValues)[number];

export const taskReachEntrySchema = z.strictObject({
  /** The connection's reference (`IntegrationRow.ref`): a replaced connection is a new one. */
  connection: z.string().min(1).max(80),
  /** The connection's name when given, for the task's page and timeline. */
  name: z.string().max(200),
  actions: taskReachActionsSchema,
  /**
   * The grant's identity: kept while the entry only narrows or widens, new
   * when it was taken back and given again, so what was kept under the one
   * is never taken for the other.
   */
  grant: z.string().min(1).max(80),
  /**
   * Actions that came back into what the entry covers after it narrowed past
   * them, each with the identity it came back under: what an action's call
   * or yes began under is never taken for the one it was lost under, while
   * every other action keeps its own.
   */
  returned: z.record(z.string().max(200), z.string().max(80)).optional(),
  by: z.enum(taskReachByValues),
  /** Why the task needs it, in the giver's words. */
  why: z.string().max(1000),
  at: z.number(),
});
export type TaskReachEntry = z.infer<typeof taskReachEntrySchema>;

/** What a task's page shows of an entry; the actions as words, never a signature. */
export const taskReachViewSchema = z.strictObject({
  connection: z.string(),
  name: z.string(),
  actions: z.enum(["all", "reads", "named"]),
  named: z.array(z.string()).optional(),
  by: z.enum(taskReachByValues),
  why: z.string(),
  at: z.number(),
});
export type TaskReachView = z.infer<typeof taskReachViewSchema>;

export function taskReachView(entry: TaskReachEntry): TaskReachView {
  return {
    connection: entry.connection,
    name: entry.name,
    actions: entry.actions.kind,
    ...(entry.actions.kind === "named" ? { named: entry.actions.actions.map((a) => a.name) } : {}),
    by: entry.by,
    why: entry.why,
    at: entry.at,
  };
}
