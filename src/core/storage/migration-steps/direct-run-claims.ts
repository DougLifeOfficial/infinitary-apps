import type { Migration } from "../migration";

/**
 * A direct automation run's consumed task claim (docs/saved-data/direct-run-claims.md).
 * TaskService is the only writer. Dropping the table reverses it.
 */
// i18n-exempt: SQL, never shown
export const migration: Migration = `
  CREATE TABLE IF NOT EXISTS direct_run_claims (
    run_id INTEGER PRIMARY KEY,
    rule_id TEXT NOT NULL,
    task_id TEXT NOT NULL UNIQUE,
    inbox_id INTEGER NOT NULL
  );
`;
