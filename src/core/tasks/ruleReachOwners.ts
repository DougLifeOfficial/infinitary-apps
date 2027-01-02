import type { TaskService } from "./taskService";
import type { TaskWriter } from "./taskWriter";

export type RuleReachOwner = {
  run: number;
  ruleId: string;
  taskId: string;
  connection: string;
  state: "held" | "blocked" | "ended";
};

type OwnerRow = {
  run_id: number;
  rule_id: string;
  task_id: string;
  connection: string;
  state: RuleReachOwner["state"];
};

/** Reservations are ownership facts, not connection grants. */
export class RuleReachOwners {
  constructor(
    private readonly writer: TaskWriter,
    private readonly tasks: TaskService,
  ) {}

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
        state: row.state,
      }
    );
  }

  holdsRule(ruleId: string): boolean {
    // i18n-exempt: SQL, never shown
    return (
      this.writer.db
        .prepare("SELECT 1 FROM rule_reach_owners WHERE rule_id = ? AND state = 'held'")
        .get(ruleId) !== undefined
    );
  }

  heldFor(ruleId: string): RuleReachOwner[] {
    // i18n-exempt: SQL, never shown
    const rows = this.writer.db
      .prepare("SELECT * FROM rule_reach_owners WHERE rule_id = ? AND state = 'held'")
      .all(ruleId) as OwnerRow[];
    return rows.map((row) => ({
      run: row.run_id,
      ruleId: row.rule_id,
      taskId: row.task_id,
      connection: row.connection,
      state: row.state,
    }));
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
      const state: RuleReachOwner["state"] = this.holdsRule(direct.ruleId) ? "blocked" : "held";
      // i18n-exempt: SQL, never shown
      this.writer.db
        .prepare(
          "INSERT INTO rule_reach_owners (run_id, rule_id, task_id, connection, state) VALUES (?, ?, ?, ?, ?)",
        )
        .run(run, direct.ruleId, taskId, connection, state);
      return { run, ruleId: direct.ruleId, taskId, connection, state };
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

  endConnection(taskId: string, connection: string): void {
    this.writer.write(() => {
      // i18n-exempt: SQL, never shown
      this.writer.db
        .prepare(
          "UPDATE rule_reach_owners SET state = 'ended' WHERE task_id = ? AND connection = ? AND state = 'held'",
        )
        .run(taskId, connection);
    })();
  }

  /** A stale ending cannot affect another run's reservation. */
  end(owner: Pick<RuleReachOwner, "run" | "ruleId" | "taskId" | "connection">): boolean {
    return this.writer.write(() => {
      // i18n-exempt: SQL, never shown
      const changed = this.writer.db
        .prepare(
          "UPDATE rule_reach_owners SET state = 'ended' WHERE run_id = ? AND rule_id = ? AND task_id = ? AND connection = ? AND state = 'held'",
        )
        .run(owner.run, owner.ruleId, owner.taskId, owner.connection);
      return changed.changes === 1;
    })();
  }
}
