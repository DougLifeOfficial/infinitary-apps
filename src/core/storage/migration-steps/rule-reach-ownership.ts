import type { Migration } from "../migration";

/**
 * Rule-owned run reservations and one-time retirements (docs/saved-data/rule-reach-ownership.md).
 * TaskService is the only writer. Dropping the two tables reverses it.
 */
// i18n-exempt: SQL, never shown
export const migration: Migration = `
  CREATE TABLE IF NOT EXISTS rule_reach_owners (
    run_id INTEGER PRIMARY KEY,
    rule_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    connection TEXT NOT NULL,
    generation TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('held', 'blocked', 'ended'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS rule_reach_one_holder
    ON rule_reach_owners (rule_id) WHERE state = 'held';
  CREATE INDEX IF NOT EXISTS rule_reach_task_holder
    ON rule_reach_owners (task_id) WHERE state = 'held';
  CREATE TABLE IF NOT EXISTS rule_reach_retirements (
    rule_id TEXT PRIMARY KEY
  );
`;
