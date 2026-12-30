import type { IntegrationView } from "@shared/integrations";

type Row = Pick<
  IntegrationView,
  "takesTasksGiven" | "tasksGiven" | "useOn" | "useOnUnread" | "ref"
>;

/** The two settings as the row held them when the picker opened. */
export type PickerBase = {
  /** The connection as it was when the picker opened, which a replacement under the same id is not. */
  ref: string | undefined;
  useOn: readonly string[] | undefined;
  useOnUnread: boolean;
  takesTasksGiven: boolean;
  tasksGiven: Row["tasksGiven"];
};

export function baseOf(row: Row): PickerBase {
  return {
    ref: row.ref,
    useOn: row.useOn,
    useOnUnread: row.useOnUnread === true,
    takesTasksGiven: row.takesTasksGiven === true,
    tasksGiven: row.tasksGiven,
  };
}

/** What the person decided in the picker. */
export type PickerChoice = {
  projects: string[] | null;
  /** The person picked All projects or Selected projects, which an unread Use on needs. */
  useOnChosen: boolean;
  limit: boolean;
  /** The person ticked or unticked the limit, which an unread one needs. */
  limitTouched: boolean;
};

/**
 * Where the limit box starts. An unread limit serves no task, so its box
 * opens ticked, but it is written only once the person touched it.
 */
export function limitStartsOn(row: Pick<Row, "tasksGiven">): boolean {
  return row.tasksGiven !== undefined;
}

/** The setting the person must still decide before Save, if the app could not read it. */
export function mustChoose(base: PickerBase, choice: PickerChoice): "useOn" | "limit" | null {
  if (base.useOnUnread && !choice.useOnChosen) return "useOn";
  if (base.tasksGiven === "unread" && !choice.limitTouched) return "limit";
  return null;
}

function sameProjects(a: readonly string[] | undefined, b: readonly string[] | null | undefined) {
  if (!a || !b) return !a && !b;
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * What Save writes: a setting only where the person changed it, or where the
 * app could not read it and they chose. A setting that changed since the
 * picker opened is never written over, so a stale edit is refused instead.
 */
export function pickerPatch(
  base: PickerBase,
  live: Row,
  choice: PickerChoice,
): { patch: { useOn?: string[] | null; tasksGiven?: boolean } } | { stale: true } {
  // A connection replaced under the same id is another one, whatever its settings read.
  if (base.ref !== live.ref) return { stale: true };
  const patch: { useOn?: string[] | null; tasksGiven?: boolean } = {};
  if (base.useOnUnread ? choice.useOnChosen : !sameProjects(base.useOn, choice.projects)) {
    if ((live.useOnUnread === true) !== base.useOnUnread || !sameProjects(live.useOn, base.useOn))
      return { stale: true };
    patch.useOn = choice.projects;
  }
  if (
    base.takesTasksGiven &&
    (base.tasksGiven === "unread"
      ? choice.limitTouched
      : choice.limit !== (base.tasksGiven === true))
  ) {
    if (live.tasksGiven !== base.tasksGiven) return { stale: true };
    patch.tasksGiven = choice.limit;
  }
  return { patch };
}
