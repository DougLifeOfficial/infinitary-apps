import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { useEffect, useState } from "react";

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
  // What the Remove press answered, shown until the task's own detail says otherwise; a
  // connection the first mate gives again later arrives through `entries`, never hidden here.
  const [answered, setAnswered] = useState<readonly Entry[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const seen = JSON.stringify(entries);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the detail changing is the signal
  useEffect(() => setAnswered(null), [seen]);
  const remove = (entry: Entry) => {
    setFailed(null);
    window.infinitary.integrations
      .reach(
        taskId,
        entry.connection,
        "none",
        // i18n-exempt: the reason is kept on the task's timeline as written, in English, like the host's other lines
        "The captain removed it on the task's page.",
        "captain",
      )
      .then(setAnswered)
      .catch(() => setFailed(entry.connection));
  };
  return (
    <ul data-record-connections="" style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {(answered ?? entries).map((entry) => (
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
