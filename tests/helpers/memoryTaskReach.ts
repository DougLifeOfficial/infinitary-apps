import { englishOf, type Said } from "@shared/i18n/said";
import type { TaskReachEntry } from "@shared/taskReach";

/** The task record's entries as the host keeps them, in memory. */
export function memoryReach(
  revoke: (
    taskId: string,
    connection: string,
    keep: (action: string) => boolean,
  ) => void = () => {},
  revokeAll: (connection: string) => void = () => {},
) {
  const entries = new Map<string, TaskReachEntry[]>();
  const notes: string[] = [];
  const lines: Said[] = [];
  const audits: unknown[] = [];
  return {
    entries,
    notes,
    lines,
    audits,
    host: {
      entries: (taskId: string) => entries.get(taskId) ?? [],
      holders: () => [...entries.entries()].filter(([, held]) => held.length > 0).map(([id]) => id),
      set: (taskId: string, next: readonly TaskReachEntry[]) => {
        entries.set(taskId, [...next]);
      },
      revoke,
      revokeAll,
      note: (_taskId: string, line: Said) => {
        lines.push(line);
        notes.push(englishOf(line));
      },
      audit: (_taskId: string, event: unknown) => {
        audits.push(event);
      },
    },
  };
}
