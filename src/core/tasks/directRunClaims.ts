import { ScheduleStore } from "../storage/scheduleStore";
import type { TaskService } from "./taskService";
import type { TaskWriter } from "./taskWriter";

export type DirectRunSource = { ruleId: string; run: number; inboxId: number };
export type DirectRunClaim = DirectRunSource & { taskId: string };

/** A durable consumed-run record; it grants no connection. */
export class DirectRunClaims {
  private readonly schedules: ScheduleStore;

  constructor(
    private readonly writer: TaskWriter,
    private readonly tasks: TaskService,
  ) {
    this.schedules = new ScheduleStore(writer.db);
  }

  /** The connection the rule gives its run's one task, read in the task write. */
  givenConnection(ruleId: string): string | undefined {
    return this.schedules.get(ruleId)?.given?.connection;
  }

  get(run: number): DirectRunClaim | undefined {
    // i18n-exempt: SQL, never shown
    const row = this.writer.db
      .prepare("SELECT rule_id, run_id, task_id, inbox_id FROM direct_run_claims WHERE run_id = ?")
      .get(run) as
      | { rule_id: string; run_id: number; task_id: string; inbox_id: number }
      | undefined;
    return (
      row && { ruleId: row.rule_id, run: row.run_id, taskId: row.task_id, inboxId: row.inbox_id }
    );
  }

  claim(taskId: string, source: DirectRunSource): boolean {
    return this.writer.write(() => {
      const existing = this.get(source.run);
      if (existing)
        return (
          existing.taskId === taskId &&
          existing.ruleId === source.ruleId &&
          existing.inboxId === source.inboxId
        );
      const task = this.writer.store.get(taskId);
      const origin = this.tasks.capture.savedOrigin(taskId);
      const run = this.schedules.runByInbox(source.inboxId);
      if (
        task?.kind !== "work" ||
        task.status !== "open" ||
        task.parentId !== null ||
        task.shape?.program_part !== undefined ||
        this.tasks.graph.discoveredOrigins(taskId).length > 0 ||
        origin?.kind !== "automation" ||
        origin.ruleId !== source.ruleId ||
        origin.run !== source.run ||
        !run ||
        run.id !== source.run ||
        run.scheduleId !== source.ruleId
      )
        return false;
      // i18n-exempt: SQL, never shown
      const inserted = this.writer.db
        .prepare(
          "INSERT OR IGNORE INTO direct_run_claims (run_id, rule_id, task_id, inbox_id) VALUES (?, ?, ?, ?)",
        )
        .run(source.run, source.ruleId, taskId, source.inboxId);
      return inserted.changes === 1;
    })();
  }
}
