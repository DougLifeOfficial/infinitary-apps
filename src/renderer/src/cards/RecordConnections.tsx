import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { useState } from "react";

type Entry = NonNullable<TaskDetail["connections"]>[number];

/** One connection a task was given, with how much of it. */
export function connectionWords(entry: Entry): string {
  if (entry.actions === "all") return m.cardRecordConnectionAll({ name: entry.name });
  if (entry.actions === "reads") return m.cardRecordConnectionReads({ name: entry.name });
  return m.cardRecordConnectionNamed({
    name: entry.name,
    actions: formatList(entry.named ?? []),
  });
}

/**
 * The connections given to the task, each with its own Remove, which takes it
 * back as the captain (docs/integrations.md, "Only tasks given it"). The
 * button is a real button, so the keyboard reaches and presses it.
 */
export function RecordConnections({
  taskId,
  entries,
}: {
  taskId: string;
  entries: readonly Entry[];
}) {
  const [gone, setGone] = useState<readonly string[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const remove = (entry: Entry) => {
    setFailed(null);
    window.infinitary.integrations
      .reach(
        taskId,
        entry.connection,
        "none",
        "The captain removed it on the task's page.",
        "captain",
      )
      .then(() => setGone((now) => [...now, entry.connection]))
      .catch(() => setFailed(entry.connection));
  };
  return (
    <ul data-record-connections="" style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {entries
        .filter((entry) => !gone.includes(entry.connection))
        .map((entry) => (
          <li key={entry.connection} data-record-connection={entry.connection}>
            <span>{connectionWords(entry)}</span>{" "}
            <button
              type="button"
              aria-label={m.cardRecordConnectionRemove({ name: entry.name })}
              onClick={() => remove(entry)}
            >
              {m.cardRecordConnectionRemoveShort()}
            </button>
            {failed === entry.connection && (
              <span role="alert"> {m.cardRecordConnectionRemoveFailed()}</span>
            )}
          </li>
        ))}
    </ul>
  );
}
