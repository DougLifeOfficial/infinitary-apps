import type { IntegrationView } from "@shared/integrations";

type Row = Pick<IntegrationView, "takesTasksGiven" | "tasksGiven">;

/**
 * Where the picker's task-limit box starts. A limit that could not be read
 * (`unread`) serves no task, so the box opens ticked: saving without touching
 * it keeps the connection closed instead of opening it to every task.
 */
export function limitStartsOn(row: Row): boolean {
  return row.tasksGiven !== undefined;
}

/** What the picker's one Save writes beside Use on: the limit only where it changed or was unread. */
export function limitPatch(row: Row, limitTasks: boolean): { tasksGiven?: boolean } {
  if (!row.takesTasksGiven) return {};
  return row.tasksGiven === "unread" || limitTasks !== (row.tasksGiven === true)
    ? { tasksGiven: limitTasks }
    : {};
}
