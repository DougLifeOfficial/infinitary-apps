import type { TaskReachEntry } from "@shared/taskReach";

/** The task record's entries as the host keeps them, in memory. */
export function memoryReach() {
  const entries = new Map<string, TaskReachEntry[]>();
  const notes: string[] = [];
  const audits: unknown[] = [];
  return {
    entries,
    notes,
    audits,
    host: {
      entries: (taskId: string) => entries.get(taskId) ?? [],
      holders: () => [...entries.entries()].filter(([, held]) => held.length > 0).map(([id]) => id),
      set: (taskId: string, next: readonly TaskReachEntry[]) => {
        entries.set(taskId, [...next]);
      },
      note: (_taskId: string, text: string) => {
        notes.push(text);
      },
      audit: (_taskId: string, event: unknown) => {
        audits.push(event);
      },
    },
  };
}
