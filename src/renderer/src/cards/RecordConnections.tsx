import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { useEffect, useRef, useState } from "react";
import { Button } from "../design";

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
 * back as the captain (docs/integrations.md, "Only tasks given it"). The rows
 * are always the task's own subscribed entries, so a connection the first
 * mate gives again is never hidden by an older answer. A press marks its row
 * busy until the withdrawal settles, so a connection given again under the same reference keeps its
 * Remove, and a failed press keeps Remove for a retry; once the row goes, focus moves to the next Remove unless the person has already moved on.
 */
export function RecordConnections({
  taskId,
  entries,
}: {
  taskId: string;
  entries: readonly Entry[];
}) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const pressed = useRef(new Set<string>());
  // Where a press handed focus, and the row whose removal failed and wants it back.
  const handedTo = useRef<Element | null>(null);
  const retry = useRef<string | null>(null);
  const before = useRef(entries);
  useEffect(() => {
    const present = new Set(entries.map((entry) => entry.connection));
    const goneAt = before.current.findIndex(
      (entry) => pressed.current.has(entry.connection) && !present.has(entry.connection),
    );
    for (const connection of pressed.current)
      if (!present.has(connection)) pressed.current.delete(connection);
    setBusy((now) => new Set([...now].filter((connection) => present.has(connection))));
    // Only a person still on the removed row's control (or on nothing, as a pressed Remove leaves it) is moved on; one who tabbed elsewhere keeps their place.
    const active = document.activeElement;
    const stranded =
      !active ||
      active === document.body ||
      (list.current?.contains(active) === true && (active as HTMLButtonElement).disabled === true);
    if (goneAt >= 0 && stranded) {
      const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])");
      const next = buttons?.[Math.min(goneAt, (buttons?.length ?? 1) - 1)];
      (next ?? list.current)?.focus();
    }
    before.current = entries;
  }, [entries]);
  useEffect(() => {
    const row = retry.current;
    if (row === null || failed !== row || busy.has(row)) return;
    retry.current = null;
    const active = document.activeElement;
    // A person who has since gone elsewhere keeps their place; only the hand-off's landing is taken back.
    if (!active || active === document.body || active === handedTo.current)
      for (const item of list.current?.querySelectorAll<HTMLElement>("[data-record-connection]") ??
        [])
        if (item.dataset.recordConnection === row) item.querySelector("button")?.focus();
  }, [failed, busy]);
  const remove = (entry: Entry) => {
    setFailed(null);
    handedTo.current = null;
    pressed.current.add(entry.connection);
    setBusy((now) => new Set(now).add(entry.connection));
    // The last row's removal unmounts this cell, so focus first goes to the facts strip around it, which stays.
    if (entries.length === 1) {
      const around = list.current?.closest<HTMLElement>("[data-record-strip]");
      if (around) {
        around.tabIndex = -1;
        around.focus({ preventScroll: true });
        handedTo.current = around;
      }
    } else {
      // Disabling the pressed button drops focus to the window's own landing (the message box) before the row goes, so a pressed button that holds focus hands it on now.
      const buttons = [
        ...(list.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? []),
      ];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (at >= 0) {
        handedTo.current = buttons[at + 1] ?? buttons[at - 1] ?? null;
        (handedTo.current as HTMLButtonElement | null)?.focus();
      }
    }
    const settled = () =>
      setBusy((now) => new Set([...now].filter((connection) => connection !== entry.connection)));
    window.infinitary.integrations
      .reach(taskId, entry.connection, "none", m.cardRecordConnectionRemoveReason(), "captain")
      .then(settled)
      .catch(() => {
        pressed.current.delete(entry.connection);
        retry.current = entry.connection;
        settled();
        setFailed(entry.connection);
      });
  };
  return (
    <ul
      ref={list}
      tabIndex={-1}
      data-record-connections=""
      style={{ listStyle: "none", margin: 0, padding: 0 }}
    >
      {entries.map((entry) => (
        <li key={entry.connection} data-record-connection={entry.connection}>
          <span>{connectionWords(entry)}</span>{" "}
          <Button
            size="sm"
            variant="secondary"
            aria-label={m.cardRecordConnectionRemove({ name: entry.name })}
            disabled={busy.has(entry.connection)}
            onClick={() => remove(entry)}
          >
            {m.cardRecordConnectionRemoveShort()}
          </Button>
          {failed === entry.connection && (
            <span role="alert"> {m.cardRecordConnectionRemoveFailed()}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
