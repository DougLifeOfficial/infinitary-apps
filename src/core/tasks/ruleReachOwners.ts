import { randomUUID } from "node:crypto";
import { ScheduleStore } from "../storage/scheduleStore";
import type { TaskService } from "./taskService";
import type { TaskWriter } from "./taskWriter";

export type RuleReachOwner = {
  run: number;
  ruleId: string;
  taskId: string;
  connection: string;
  generation: string;
  state: "held" | "blocked" | "ended";
};

type OwnerRow = {
  run_id: number;
  rule_id: string;
  task_id: string;
  connection: string;
  generation: string;
  state: RuleReachOwner["state"];
};

/** Reservations are ownership facts, not connection grants. */
export class RuleReachOwners {
  private readonly schedules: ScheduleStore;

  constructor(
    private readonly writer: TaskWriter,
    private readonly tasks: TaskService,
  ) {
    this.schedules = new ScheduleStore(writer.db);
  }

  get(run: number): RuleReachOwner | undefined {
    // i18n-exempt: SQL, never shown
    const row = this.writer.db
      .prepare("SELECT * FROM rule_reach_owners WHERE run_id = ?")
      .get(run) as OwnerRow | undefined;
    return (
      row && {
        run: row.run_id,
        ruleId: row.rule_id,
        taskId: row.task_id,
        connection: row.connection,
        generation: row.generation,
        state: row.state,
      }
    );
  }

  retired(ruleId: string): boolean {
    // i18n-exempt: SQL, never shown
    return (
      this.writer.db
        .prepare("SELECT 1 FROM rule_reach_retirements WHERE rule_id = ?")
        .get(ruleId) !== undefined
    );
  }

  reserve(run: number, taskId: string, connection: string): RuleReachOwner | undefined {
    return this.writer.write(() => {
      const direct = this.tasks.directRunClaims.get(run);
      if (!direct || direct.taskId !== taskId || !connection) return undefined;
      const prior = this.get(run);
      if (prior)
        return prior.taskId === taskId && prior.connection === connection ? prior : undefined;
      const candidate = this.writer.store.get(taskId);
      if (!candidate || this.tasks.isClosed(candidate)) return undefined;
      // i18n-exempt: SQL, never shown
      const held = this.writer.db
        .prepare(
          "SELECT run_id, task_id FROM rule_reach_owners WHERE rule_id = ? AND state = 'held'",
        )
        .get(direct.ruleId) as { run_id: number; task_id: string } | undefined;
      if (held) {
        const previous = this.writer.store.get(held.task_id);
        if (!previous || this.tasks.isClosed(previous)) {
          // i18n-exempt: SQL, never shown
          this.writer.db
            .prepare(
              "UPDATE rule_reach_owners SET state = 'ended' WHERE run_id = ? AND state = 'held'",
            )
            .run(held.run_id);
        }
      }
      // i18n-exempt: SQL, never shown
      const live =
        this.writer.db
          .prepare("SELECT 1 FROM rule_reach_owners WHERE rule_id = ? AND state = 'held'")
          .get(direct.ruleId) !== undefined;
      const state: RuleReachOwner["state"] =
        live || this.retired(direct.ruleId) ? "blocked" : "held";
      const generation = randomUUID();
      // i18n-exempt: SQL, never shown
      this.writer.db
        .prepare(
          "INSERT INTO rule_reach_owners (run_id, rule_id, task_id, connection, generation, state) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(run, direct.ruleId, taskId, connection, generation, state);
      return { run, ruleId: direct.ruleId, taskId, connection, generation, state };
    })();
  }

  endTask(taskId: string): void {
    this.writer.write(() => {
      // i18n-exempt: SQL, never shown
      this.writer.db
        .prepare(
          "UPDATE rule_reach_owners SET state = 'ended' WHERE task_id = ? AND state = 'held'",
        )
        .run(taskId);
    })();
  }

  /** Retirement ends future reservations, not the generation already held by the running task. */
  retireOneTime(ruleId: string): boolean {
    return this.writer.write(() => {
      if (this.retired(ruleId)) return true;
      const rule = this.schedules.get(ruleId);
      if (rule?.spec.kind !== "once" || rule.state !== "completed") return false;
      // i18n-exempt: SQL, never shown
      this.writer.db
        .prepare("INSERT OR IGNORE INTO rule_reach_retirements (rule_id) VALUES (?)")
        .run(ruleId);
      return true;
    })();
  }

  /** A stale ending cannot affect another generation or an independently given entry. */
  end(
    owner: Pick<RuleReachOwner, "run" | "ruleId" | "taskId" | "connection" | "generation">,
  ): boolean {
    return this.writer.write(() => {
      // i18n-exempt: SQL, never shown
      const changed = this.writer.db
        .prepare(
          "UPDATE rule_reach_owners SET state = 'ended' WHERE run_id = ? AND rule_id = ? AND task_id = ? AND connection = ? AND generation = ? AND state = 'held'",
        )
        .run(owner.run, owner.ruleId, owner.taskId, owner.connection, owner.generation);
      return changed.changes === 1;
    })();
  }
}
