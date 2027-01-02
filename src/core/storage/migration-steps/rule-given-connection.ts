import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * The connection an Automation rule gives to the one task each run starts
 * (docs/saved-data/rule-given-connection.md): null on every existing row.
 * ScheduleStore is the only writer. Dropping the column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "schedules", "given_connection", "TEXT");
