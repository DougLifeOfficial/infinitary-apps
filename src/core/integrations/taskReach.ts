import { randomUUID } from "node:crypto";
import { savedUseOn } from "@shared/accountUseOn";
import * as m from "@shared/i18n/messages.generated";
import { englishOf, type Said, type SaidPart, said } from "@shared/i18n/said";
import {
  type IntegrationSettingsPatch,
  integrationTakesUseOn,
  PICKER_STALE,
} from "@shared/integrations";
import {
  TASK_REACH_MAX_ENTRIES,
  type TaskReachBy,
  type TaskReachEntry,
  type TaskReachView,
  taskReachView,
} from "@shared/taskReach";
import { actionSignature, signatureHolds } from "../yeses/integrationYeses";
import type { IntegrationActionSpec, IntegrationAnswer, IntegrationCaller } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { actionChanged, replacedWhy } from "./connectionRows";
import { refusedBy } from "./refusalGate";
import { IntegrationRefusal } from "./serviceTypes";
import type { IntegrationSettingsStore, SavedUseOn } from "./store";
import type { ConnectionUseOnGate } from "./useOn";

/**
 * Only tasks given it (docs/integrations.md): inside a connection's Use on, a
 * connection the captain marked is reached only by tasks that hold an entry
 * for it, and only by the actions the entry gives. The check runs after Use
 * on's and before any rule or yes, on every door Use on checks; Use on's own
 * file, rule and words are not touched.
 *
 * The mark is kept in `use-on.json` beside each connection's Use on, under
 * the key `~<connection id>`, so one writer saves both and one unread rule
 * covers both: an older build reads such a key as the Use on of a connection
 * that does not exist, and so drops the task limit while Use on stays.
 */

/** The key a connection's mark is kept under in `use-on.json`. */
export const markKey = (id: string): string => `~${id}`;
/** Where a connection's unmarked time keeps its identity, in the mark's own file so it outlives a restart. */
const crossKey = (id: string): string => `^${id}`;
const MARKED = ["tasks"] as const;

/**
 * What the first mate and a crewmate read of a connection that serves only
 * tasks given it: said on that connection's roster entry.
 */
export const TASKS_GIVEN_WORDS =
  // i18n-exempt: words served to the first mate and the crew, which stay English
  "Only tasks given it reach this connection. A task holds it only when the first mate gave it from its brief, or an Automation rule gave it to the one task that run starts, and then only for the actions given; any other task is refused with no card. A second giver is refused.";

const RULE_GIVER_WORDS =
  // i18n-exempt: words served to the first mate and the crew, which stay English
  "If this task's work needs it, say so in your report so the first mate can give it.";

/** What the host keeps of the entries and says of a change. */
export interface TaskReachHost {
  /** The connections given to an open task; none for a closed or unknown one. */
  entries(taskId: string): readonly TaskReachEntry[];
  /** Every open task that holds an entry, for ending those that no longer hold. */
  holders(): readonly string[];
  /** Replace an open task's entries whole. */
  set(taskId: string, entries: readonly TaskReachEntry[]): void;
  /**
   * End the task's waiting asks and kept yeses for this connection's actions
   * `keep` no longer names, so a grant that comes back later is a new one
   * that asks again.
   */
  revoke(taskId: string, connection: string, keep: (action: string) => boolean): void;
  /** The same for every open task, for the approvals that began before the connection was marked. */
  revokeAll(connection: string): void;
  /** One line on the task's timeline naming who changed it and why. */
  note(taskId: string, line: Said): void;
  /** The change on the organization's audit stream (`integration.reach`). */
  audit(
    taskId: string,
    event: {
      kind: string;
      connection: string;
      change: "given" | "narrowed" | "withdrawn" | "ended";
      actions: string;
      by: TaskReachBy | "host";
    },
  ): void;
}

/** A reason on the timeline: words a person or agent wrote, or the app's own, worded where they are shown. */
type Why = string | SaidPart;
const WHY = {
  unmarked: { m: "timelineReachWhyUnmarked" },
  notMarked: { m: "timelineReachWhyNotMarked" },
  recovered: { m: "timelineReachWhyRecovered" },
  project: { m: "timelineReachWhyProject" },
  removed: { m: "timelineReachWhyRemoved" },
  allChanged: { m: "timelineReachWhyAllChanged" },
  someChanged: { m: "timelineReachWhySomeChanged" },
  rule: { m: "timelineReachWhyRule" },
  ruleChanged: { m: "timelineReachWhyRuleChanged" },
  ruleRemoved: { m: "timelineReachWhyRuleRemoved" },
} as const satisfies Record<string, SaidPart>;

function whyWords(why: Why): string {
  return (typeof why === "string" ? why : englishOf(why)).trim();
}

/** The three rule reasons, as facts the timeline words where they are shown. */
export const RULE_TIMELINE_WHY = {
  gave: WHY.rule,
  changed: WHY.ruleChanged,
  removed: WHY.ruleRemoved,
} as const;

/** What `give` asks for: every action, the reads, or actions by name. */
export type PickerOpened = NonNullable<IntegrationSettingsPatch["opened"]>;
export type GivenActions = "all" | "reads" | readonly string[];

const WHO = {
  firstmate: { m: "timelineReachWhoFirstmate" },
  captain: { m: "timelineReachWhoCaptain" },
  plan: { m: "timelineReachWhoPlan" },
  rule: { m: "timelineReachWhoRule" },
  host: { m: "timelineReachWhoApp" },
} as const satisfies Record<TaskReachBy | "host", SaidPart>;

/** An entry's actions as the timeline words them: all, the reads, or the names. */
function actionsPart(entry: TaskReachEntry): SaidPart | string {
  if (entry.actions.kind === "all") return { m: "timelineReachAll" };
  if (entry.actions.kind === "reads") return { m: "timelineReachReads" };
  return entry.actions.actions.map((action) => action.name).join(", ");
}

function actionsWords(entry: TaskReachEntry): string {
  return entry.actions.kind === "named"
    ? entry.actions.actions.map((action) => action.name).join(", ")
    : entry.actions.kind;
}

/** What a refusal says of an action the connection does not have. */
export function unknownActionWords(
  name: string,
  action: string,
  given: readonly IntegrationActionSpec[],
): string {
  // i18n-exempt: words served to the crew, which stay English
  return `${name} has no action "${action}". Its actions: ${given.map((spec) => spec.name).join(", ")}.`;
}

/**
 * What a call or ask rests on: the connection by reference, the action and
 * its signature, and the grant the task held when it began (null where the
 * connection is not limited). `stands` reads each again after a wait, so a
 * grant taken back and given again is not the one the wait began under.
 */
export type Standing = {
  ref: string;
  name: string;
  action: string;
  signature: string;
  grant: string | null;
};

/** Marks the identity an action took on while it was out of reach, which no call begun before it shares. */
const LOST = "lost:";

/**
 * An action's own entry in a record of identities. Action names are provider data, so one named
 * `constructor` must read as missing, never as the function every object inherits.
 */
function ownId(record: Record<string, string> | undefined, name: string): string | undefined {
  if (!record || !Object.hasOwn(record, name)) return undefined;
  const id = record[name];
  return typeof id === "string" ? id : undefined;
}

/** Writes as an own property, so a name such as `__proto__` is kept as data, not taken as the prototype. */
function putId(record: Record<string, string>, name: string, id: string): void {
  Object.defineProperty(record, name, {
    value: id,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** The identity an action's call began under: the entry's, with the one the action came back under. */
function heldGrant(entry: TaskReachEntry, action?: string): string {
  return `${entry.grant}${action ? (ownId(entry.returned, action) ?? "") : ""}`;
}

/** Whether an entry's actions cover this action as it is now. */
function covers(entry: TaskReachEntry, spec: IntegrationActionSpec): boolean {
  switch (entry.actions.kind) {
    case "all":
      return true;
    case "reads":
      return spec.effect === "reads";
    case "named":
      return entry.actions.actions.some(
        (action) => action.name === spec.name && signatureHolds(spec, action.signature),
      );
  }
}

export class TaskReachGate {
  constructor(
    private readonly options: {
      store: IntegrationSettingsStore;
      useOn: ConnectionUseOnGate;
      rowName: (row: Row) => string;
      rows: () => Row[];
      find: (name: string) => Row | { text: string };
      host?: TaskReachHost;
      now: () => number;
    },
  ) {}

  /**
   * Whether the connection serves only tasks given it. `unread` while
   * `use-on.json` cannot be read, or after it was started again and the
   * captain has not yet chosen for this connection, so no task reaches it.
   */
  marked(row: Row): boolean | "unread" {
    if (!integrationTakesUseOn(row.binding.kind)) return false;
    const all = this.options.store.readUseOn();
    if (all === undefined) return "unread";
    const mark = all[markKey(row.connection.id)];
    return mark === "unread" ? "unread" : mark !== undefined;
  }

  /**
   * Mark or unmark a connection, in the same file as its Use on. Unmarking
   * ends every entry for it: a task keeps nothing a mark once gave it.
   */
  setMarked(row: Row, on: boolean): void {
    if (!integrationTakesUseOn(row.binding.kind))
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        `${this.options.rowName(row)} takes no Use on, so it cannot be limited to tasks given it.`,
      );
    const all = this.options.store.readUseOn();
    if (all === undefined)
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        "Save the connection's Use on first: the app could not read the file that holds it.",
      );
    const was = this.marked(row);
    if (on) all[markKey(row.connection.id)] = [...MARKED];
    else delete all[markKey(row.connection.id)];
    if (was === "unread" || (was === true) !== on)
      all[crossKey(row.connection.id)] = [randomUUID()];
    this.options.store.writeUseOn(all);
    this.crossed(row, was, on);
  }

  /** The identity of this connection's unmarked time: null until a mark has crossed it. */
  private unmarkedOf(row: Row): string | null {
    const saved = this.options.store.readUseOn()?.[crossKey(row.connection.id)];
    return Array.isArray(saved) ? (saved[0] ?? null) : null;
  }

  /**
   * The mark was saved. A connection without it carries no grant, so a crossing in either direction gives its
   * unmarked time a new identity (`bound`): what began on one side never runs on the other, a round trip included.
   */
  private crossed(row: Row, was: boolean | "unread", on: boolean): void {
    if (!on) this.end(row.ref, WHY.unmarked, () => true);
    // What the mark was while the file could not be read is unknown, so entries kept from before it end too.
    else if (was === "unread") this.end(row.ref, WHY.recovered, () => true);
    if (was === on) return;
    if (on) this.options.host?.revokeAll(row.ref);
  }

  /**
   * Every connection's mark goes `unread` with its Use on while the file
   * cannot be read, since a mark it held could be any, so each stays closed
   * to tasks until it is saved again.
   */
  private startedAgain(): Record<string, SavedUseOn> {
    return Object.fromEntries(
      this.options
        .rows()
        .filter((other) => integrationTakesUseOn(other.binding.kind))
        .flatMap((other) => [
          [other.connection.id, "unread" as const],
          [markKey(other.connection.id), "unread" as const],
        ]),
    );
  }

  /** Before a Use on save alone starts its file again (`startedAgain`). */
  beforeUseOnSave(): void {
    if (this.options.store.readUseOn() === undefined)
      this.options.store.writeUseOn(this.startedAgain());
  }

  /**
   * A connection's Use on and its mark in one write of the file, so a save
   * cut short leaves both as they were. Ends the task's entries when the mark
   * goes, as `setMarked` does.
   */
  saveTogether(row: Row, projects: readonly string[] | null, on: boolean): void {
    if (!integrationTakesUseOn(row.binding.kind)) {
      this.setMarked(row, on);
      return;
    }
    const all = this.options.store.readUseOn() ?? this.startedAgain();
    const saved = savedUseOn(projects);
    if (saved) all[row.connection.id] = saved;
    else delete all[row.connection.id];
    const was = this.marked(row);
    if (on) all[markKey(row.connection.id)] = [...MARKED];
    else delete all[markKey(row.connection.id)];
    if (was === "unread" || (was === true) !== on)
      all[crossKey(row.connection.id)] = [randomUUID()];
    this.options.store.writeUseOn(all);
    this.crossed(row, was, on);
  }

  /** A removed connection's mark goes with it. */
  forget(id: string): void {
    const all = this.options.store.readUseOn();
    if (all?.[markKey(id)] === undefined && all?.[crossKey(id)] === undefined) return;
    delete all[markKey(id)];
    delete all[crossKey(id)];
    this.options.store.writeUseOn(all);
  }

  /** Use on's check and then this gate's: the one reach check every door reads. */
  behind(useOn: Pick<ConnectionUseOnGate, "refused">): Pick<ConnectionUseOnGate, "refused"> {
    return {
      refused: (caller, row, project) =>
        useOn.refused(caller, row, project) ?? this.refused(caller, row),
    };
  }

  /**
   * An entry holds only under the crossing identity its grant began with. The mark and that identity are one write
   * of `use-on.json`, so saving a recovered mark ends every entry given before it even if the cleanup in the task
   * store never ran.
   */
  private live(row: Row, entry: TaskReachEntry): boolean {
    return entry.grant.startsWith(`${this.unmarkedOf(row) ?? ""}:`);
  }

  private entryOf(taskId: string, row: Row): TaskReachEntry | undefined {
    return this.options.host
      ?.entries(taskId)
      .find((entry) => entry.connection === row.ref && this.live(row, entry));
  }

  /**
   * Why this caller's task may not reach this connection, or this action of
   * it; undefined when it may. Read fresh at each step. Only a task is
   * limited by the mark: the first mate, a panel and a rule's look keep the
   * reach their own checks give them.
   */
  refused(
    caller: IntegrationCaller,
    row: Row,
    wanted?: IntegrationActionSpec | string,
    grant?: string | null,
  ): IntegrationAnswer | undefined {
    const answer = this.verdict(caller, row, wanted, grant);
    return answer && refusedBy("task-reach", answer);
  }

  private verdict(
    caller: IntegrationCaller,
    row: Row,
    wanted?: IntegrationActionSpec | string,
    grant?: string | null,
  ): IntegrationAnswer | undefined {
    if (caller.kind !== "task") return undefined;
    const spec =
      typeof wanted === "string"
        ? row.connection.actions.find((action) => action.name === wanted)
        : wanted;
    const marked = this.marked(row);
    const name = this.options.rowName(row);
    const changed = (): IntegrationAnswer => ({
      // i18n-exempt: words served to the crew, which stay English
      text: `Not run: this task's reach on ${name} changed while it waited. No card was raised. Call again if its work still needs it.`,
      refused: "refused",
    });
    // A wait that began under a mark does not outlive it, and one that began without it does not carry into a mark.
    if (marked === false)
      return grant !== undefined && grant !== this.unmarkedOf(row) ? changed() : undefined;
    if (marked === "unread")
      return {
        // i18n-exempt: words served to the crew, which stay English
        text: `Not run: the app could not tell whether ${name} is limited to tasks given it, so it serves no task until the captain saves its Use on again in Settings → Integrations. No card was raised.`,
        refused: "refused",
      };
    const entry = this.entryOf(caller.taskId, row);
    if (!entry)
      return {
        // i18n-exempt: words served to the crew, which stay English
        text: `Not run: ${name} is given to tasks one at a time and this task was not given it. No card was raised and nothing started. ${RULE_GIVER_WORDS}`,
        refused: "refused",
      };
    const action = spec?.name ?? (typeof wanted === "string" ? wanted : undefined);
    if (grant !== undefined && heldGrant(entry, action) !== grant) return changed();
    // An action the connection does not have is refused before the place starts.
    if (!spec && typeof wanted === "string" && entry.actions.kind === "reads")
      return {
        text: unknownActionWords(name, wanted, this.given(row, caller)),
        refused: "refused",
      };
    // An action not yet read from the connection can still be refused by name before it starts.
    if (
      !spec &&
      typeof wanted === "string" &&
      entry.actions.kind === "named" &&
      !entry.actions.actions.some((action) => action.name === wanted)
    )
      return {
        // i18n-exempt: words served to the crew, which stay English
        text: `Not run: this task was given ${name} for ${actionsWords(entry)} only, not ${wanted}. No card was raised. ${RULE_GIVER_WORDS}`,
        refused: "refused",
      };
    if (spec && !covers(entry, spec))
      return {
        // i18n-exempt: words served to the crew, which stay English
        text: `Not run: this task was given ${name} for ${actionsWords(entry)} only, not ${spec.name}. No card was raised. ${RULE_GIVER_WORDS}`,
        refused: "refused",
      };
    return undefined;
  }

  /** The grant this caller's task holds on the row now: null where nothing limits it, "" where it holds none. */
  grantOf(caller: IntegrationCaller, row: Row, action?: string): string | null {
    return caller.kind === "task" ? this.bound(caller.taskId, row.ref, action) : null;
  }

  /** What a call of this action rests on, to be read again after a wait. */
  standingOf(caller: IntegrationCaller, row: Row, spec: IntegrationActionSpec): Standing {
    return {
      ref: row.ref,
      name: this.options.rowName(row),
      action: spec.name,
      signature: actionSignature(spec),
      grant: this.grantOf(caller, row, spec.name),
    };
  }

  /**
   * What the wait found changed, or undefined while the call still stands:
   * the connection, the action as it is now, Use on, then the task's own
   * reach under the same grant it began under. Only a task waits on a grant.
   */
  stands(caller: IntegrationCaller, was: Standing, input?: unknown): IntegrationAnswer | undefined {
    // An ask kept before connections had references names none; the service refuses it by its own rule.
    if (caller.kind !== "task" || was.ref === "") return undefined;
    const row = this.options.rows().find((other) => other.ref === was.ref);
    if (!row) return { text: replacedWhy(was.name), refused: "refused" };
    const spec = row.connection.actions.find((action) => action.name === was.action);
    if (!spec || !signatureHolds(spec, was.signature)) return actionChanged(was.name, was.action);
    // A read's input is checked too: the action it began under may take other input now.
    if (input !== undefined && !spec.input.safeParse(input).success)
      return actionChanged(was.name, was.action);
    // i18n-exempt: words served to the crew, which stay English
    const stopped = row.settings.paused
      ? `${was.name} is paused`
      : row.settings.off?.includes(spec.name)
        ? `${was.name}'s action ${spec.name} is off`
        : undefined;
    if (stopped) return { text: stopped, refused: "refused" };
    if (spec.unavailable) return actionChanged(was.name, was.action);
    return this.options.useOn.refused(caller, row) ?? this.refused(caller, row, spec, was.grant);
  }

  /**
   * The caller with the last read before a provider is sent to: a binding that waits on a link or a
   * relist after the service's own checks calls `holds` again, so a request that had not left stays unsent.
   */
  guarded(
    caller: IntegrationCaller,
    was: Standing,
    input: unknown,
    /** Told each refusal a wait reads, with the gate that returned it. */
    noticed?: (answer: IntegrationAnswer) => void,
  ): IntegrationCaller {
    if (caller.kind !== "task") return caller;
    return {
      ...caller,
      holds: () => {
        const stopped = this.stands(caller, was, input);
        if (stopped) noticed?.(stopped);
        return stopped?.text;
      },
    };
  }

  /** `grantOf` by reference: "" for a limited connection the task holds no entry of, which no grant equals. */
  bound(taskId: string, ref: string, action?: string): string | null {
    const row = this.options.rows().find((other) => other.ref === ref);
    if (!row || !integrationTakesUseOn(row.binding.kind)) return null;
    if (this.marked(row) === false) return this.unmarkedOf(row);
    const entry = this.entryOf(taskId, row);
    return entry ? heldGrant(entry, action) : "";
  }

  /** Whether a list or show names this action to this caller. */
  listed(caller: IntegrationCaller, row: Row, spec: IntegrationActionSpec): boolean {
    return !this.refused(caller, row, spec);
  }

  /** The actions a list or show names to this caller: only the ones its task was given. */
  given(row: Row, caller?: IntegrationCaller): readonly IntegrationActionSpec[] {
    if (!caller || caller.kind !== "task") return row.connection.actions;
    // The mark and the entry are read once for the whole list, not once per action.
    const marked = this.marked(row);
    if (marked === false) return row.connection.actions;
    if (marked === "unread") return [];
    const entry = this.entryOf(caller.taskId, row);
    return entry ? row.connection.actions.filter((spec) => covers(entry, spec)) : [];
  }

  /** What a row's view carries of only tasks given it. */
  rowView(row: Row): { takesTasksGiven?: true; tasksGiven?: true | "unread"; ref?: string } {
    if (!integrationTakesUseOn(row.binding.kind)) return {};
    const marked = this.marked(row);
    return marked === false
      ? { takesTasksGiven: true, ref: row.ref }
      : { takesTasksGiven: true, ref: row.ref, tasksGiven: marked === "unread" ? "unread" : true };
  }

  /**
   * Whether the picker's save was made against what is saved now: the
   * connection, Use on and the limit as the picker opened them. Read here,
   * where the settings are written, so a change another window made and this
   * one has not heard of is never written over.
   */
  assertOpened(row: Row, opened: PickerOpened): void {
    const now = { ...this.options.useOn.view(row), ...this.rowView(row) };
    const projects = (ids?: readonly string[]) => (ids ? [...ids].sort().join("\n") : undefined);
    const same =
      opened.ref === row.ref &&
      (opened.useOnUnread === true) === (now.useOnUnread === true) &&
      opened.tasksGiven === now.tasksGiven &&
      projects(opened.useOn) === projects(now.useOn);
    if (!same) throw new IntegrationRefusal(PICKER_STALE);
  }

  /** Ends the asks and yeses for the actions a narrower entry no longer covers; the ones it still covers stand. */
  private revokeBeyond(taskId: string, row: Row, entry: TaskReachEntry): void {
    this.options.host?.revoke(taskId, row.ref, (action) => {
      const spec = row.connection.actions.find((one) => one.name === action);
      return spec !== undefined && covers(entry, spec);
    });
  }

  private off(row: Row, spec: IntegrationActionSpec): boolean {
    return row.settings.off?.includes(spec.name) === true;
  }

  private rowOf(connection: string): Row {
    const row = this.options.find(connection);
    if (!("connection" in row)) throw new IntegrationRefusal(row.text);
    return row;
  }

  /** What a task's page shows: the connections it was given. */
  view(taskId: string): TaskReachView[] {
    return (this.options.host?.entries(taskId) ?? []).map(taskReachView);
  }

  /**
   * Give a task a connection: the first mate from its brief, the captain, an
   * approved plan or a rule. Refused past the connection's Use on, for a
   * connection that is not marked, and for an action it does not have.
   */
  give(input: {
    taskId: string;
    connection: string;
    actions: GivenActions;
    by: TaskReachBy;
    why: Why;
    /** What the captain approved with a plan (`approvalFacts`); the give is refused once it no longer matches. */
    approved?: { connection: string; actions: { name: string; signature: string }[] };
  }): TaskReachEntry {
    const { taskId, by } = input;
    const row = this.rowOf(input.connection);
    const host = this.options.host;
    const name = this.options.rowName(row);
    // i18n-exempt: refusals the first mate reads, which stay English
    if (!host) throw new IntegrationRefusal("Tasks are not given connections here.");
    const why = whyWords(input.why);
    if (!why)
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        "Say why this task needs it: the reason goes on the task's timeline.",
      );
    const past = this.options.useOn.refused({ kind: "task", taskId }, row);
    if (past)
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        `${past.text} Nothing was given: a connection cannot be given past its Use on.`,
      );
    if (input.approved) {
      const now = this.approvalFacts(input.connection, input.actions);
      const same =
        now !== undefined &&
        now.connection === input.approved.connection &&
        JSON.stringify(now.actions) === JSON.stringify(input.approved.actions);
      if (!same)
        throw new IntegrationRefusal(
          // i18n-exempt: a refusal the first mate reads, which stays English
          `${name} is no longer what the captain approved with the plan (it was replaced, or its actions changed). Nothing was given.`,
        );
    }
    const marked = this.marked(row);
    if (marked !== true)
      throw new IntegrationRefusal(
        marked === "unread"
          ? // i18n-exempt: a refusal the first mate reads, which stays English
            `${name}'s limit could not be read, so nothing is given until the captain saves its Use on again.`
          : // i18n-exempt: a refusal the first mate reads, which stays English
            `${name} is not limited to tasks given it, so every task in its projects already reaches it. The captain marks it in Settings → Integrations.`,
      );
    const actions: TaskReachEntry["actions"] =
      input.actions === "all"
        ? { kind: "all" }
        : input.actions === "reads"
          ? { kind: "reads" }
          : {
              kind: "named",
              actions: [...new Set(input.actions)].map((wanted) => {
                const spec = row.connection.actions.find((action) => action.name === wanted);
                if (!spec)
                  throw new IntegrationRefusal(
                    // i18n-exempt: a refusal the first mate reads, which stays English
                    `${name} has no action "${wanted}". Its actions: ${row.connection.actions.map((action) => action.name).join(", ")}.`,
                  );
                if (this.off(row, spec))
                  throw new IntegrationRefusal(
                    // i18n-exempt: a refusal the first mate reads, which stays English
                    `${name}'s action "${wanted}" is Off, so it cannot be given.`,
                  );
                return { name: spec.name, signature: actionSignature(spec) };
              }),
            };
    if (actions.kind === "named" && actions.actions.length === 0)
      // i18n-exempt: a refusal the first mate reads, which stays English
      throw new IntegrationRefusal("Name at least one action, or give all or reads.");
    const kept = host.entries(taskId);
    const earlier = kept.find((entry) => entry.connection === row.ref && this.live(row, entry));
    if (earlier && earlier.by !== by)
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        `${name} is already given to this task by ${earlier.by === "rule" ? "an Automation rule" : "another giver"}. Ask the captain to remove that entry before giving it again.`,
      );
    // The new entry replaces any entry of this connection, a recovered one included, so only the others fill slots.
    if (kept.filter((other) => other.connection !== row.ref).length >= TASK_REACH_MAX_ENTRIES)
      // i18n-exempt: a refusal the first mate reads, which stays English
      throw new IntegrationRefusal(`A task holds at most ${TASK_REACH_MAX_ENTRIES} connections.`);
    // What an entry covers is what a task can reach: an action turned Off is not covered.
    const coveredBy = (given: TaskReachEntry) =>
      new Set(
        row.connection.actions
          .filter((spec) => !this.off(row, spec) && !spec.unavailable && covers(given, spec))
          .map((spec) => spec.name),
      );
    const entry: TaskReachEntry = {
      connection: row.ref,
      name,
      actions,
      grant: earlier?.grant ?? `${this.unmarkedOf(row) ?? ""}:${randomUUID()}`,
      by,
      why: why.slice(0, 1000),
      at: this.options.now(),
    };
    const was = earlier ? coveredBy(earlier) : undefined;
    const now = coveredBy(entry);
    // An action that comes back after being lost starts its own identity: a call taken before it was lost never runs under it, and every other action keeps its yeses.
    // Every earlier id stays, the ones of actions out of reach now included, so a re-give of the same scope
    // never makes a lost action's return look like it was never lost; an empty id marks one tracked and unchanged.
    const returned: Record<string, string> = { ...earlier?.returned };
    for (const name of now)
      putId(returned, name, was && !was.has(name) ? randomUUID() : (ownId(returned, name) ?? ""));
    entry.returned = returned;
    host.set(taskId, [...kept.filter((other) => other.connection !== row.ref), entry]);
    // Narrowing is by what the entry covers now and then by how far it reaches: reads, or named reads, may cover alike today.
    // An all or reads entry made a fixed list is narrower too, though today's actions match: the future ones are out.
    const reach = (given: TaskReachEntry) => ({ all: 2, reads: 1, named: 0 })[given.actions.kind];
    const narrower =
      earlier !== undefined &&
      was !== undefined &&
      [...now].every((n) => was.has(n)) &&
      (now.size < was.size || reach(entry) < reach(earlier));
    // Any change in what it covers, a sideways one too, ends the yeses for what it no longer does.
    if (earlier) this.revokeBeyond(taskId, row, entry);
    this.said(
      taskId,
      row,
      narrower ? "narrowed" : "given",
      entry,
      by,
      typeof input.why === "string" ? why : input.why,
    );
    return entry;
  }

  /**
   * What a plan's declaration covers on its connection now: the reference and
   * each action it reaches now by signature (not Off, not unavailable), for
   * the plan card to carry; undefined when it cannot be read (no such
   * connection, one paused or not limited to tasks given it, an action it
   * lacks or has Off).
   */
  approvalFacts(
    connection: string,
    actions: GivenActions,
  ): { connection: string; actions: { name: string; signature: string }[] } | undefined {
    const found = this.options.find(connection);
    if (!("connection" in found) || this.marked(found) !== true || found.settings.paused)
      return undefined;
    // Only what a task could reach now: an action that is Off or unavailable is not covered, so its return widens the declaration.
    const specs = found.connection.actions.filter(
      (spec) => !this.off(found, spec) && !spec.unavailable,
    );
    const wanted =
      actions === "all"
        ? specs
        : actions === "reads"
          ? specs.filter((spec) => spec.effect === "reads")
          : actions.map((name) => specs.find((spec) => spec.name === name));
    if (wanted.some((spec) => spec === undefined)) return undefined;
    return {
      connection: found.ref,
      actions: (wanted as IntegrationActionSpec[])
        .map((spec) => ({ name: spec.name, signature: actionSignature(spec) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /**
   * Whether a rule may give this connection for its project. A refusal is
   * the words a save shows; the reference is what a save stores when it may.
   */
  ruleMayGive(
    connection: string,
    projectId: string | undefined,
  ): { connection: string } | { refusal: string } {
    const found = this.options.find(connection);
    if (!("connection" in found)) return { refusal: m.settingsAutomationConnectionMissing() };
    const name = this.options.rowName(found);
    const marked = this.marked(found);
    if (marked !== true)
      return {
        refusal:
          marked === "unread"
            ? m.settingsAutomationConnectionUnread({ name })
            : m.settingsAutomationConnectionNotMarked({ name }),
      };
    const past = this.options.useOn.refused({ kind: "firstmate" }, found, projectId ?? null);
    if (!past) return { connection: found.ref };
    return {
      refusal: projectId
        ? m.settingsAutomationConnectionPastUseOn({ name })
        : m.settingsAutomationConnectionNoProject({ name }),
    };
  }

  /** Take a connection back from a task. */
  withdraw(taskId: string, connection: string, by: TaskReachBy, why: string): void {
    if (!why.trim())
      // i18n-exempt: a refusal the first mate reads, which stays English
      throw new IntegrationRefusal(
        "Say why it is taken back: the reason goes on the task's timeline.",
      );
    const row = this.rowOf(connection);
    const removed = this.dropEntry(taskId, row.ref, by);
    if (removed) this.release(taskId, removed, by, why);
  }

  /**
   * The write half of a withdrawal: the one-giver check and the entry off
   * the task. Asks stay until `release`, so a rolled-back rule save does
   * not take a card down.
   */
  dropEntry(taskId: string, connection: string, by: TaskReachBy): TaskReachEntry | undefined {
    const host = this.options.host;
    const kept = host?.entries(taskId) ?? [];
    const entry = kept.find((other) => other.connection === connection);
    if (!host || !entry) return undefined;
    if (by !== "captain" && entry.by !== by) {
      const name =
        this.options.rows().find((row) => row.ref === connection)?.connection.name ?? entry.name;
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        `Cannot remove ${name}: ${entry.by === "rule" ? "an Automation rule gave" : "another giver holds"} this task's entry. Ask the captain to remove it.`,
      );
    }
    host.set(
      taskId,
      kept.filter((other) => other.connection !== connection),
    );
    return entry;
  }

  /** After the entry is already off the task: end its asks and say so. */
  release(taskId: string, entry: TaskReachEntry, by: TaskReachBy, why: Why): void {
    const host = this.options.host;
    const words = whyWords(why);
    if (!host || !words) return;
    const shown = typeof why === "string" ? words : why;
    host.revoke(taskId, entry.connection, () => false);
    const row = this.options.rows().find((other) => other.ref === entry.connection);
    if (row) {
      this.said(taskId, row, "withdrawn", entry, by, shown);
      return;
    }
    host.note(
      taskId,
      said("timelineReachWithdrew", { who: WHO[by], name: entry.name, why: shown }),
    );
    host.audit(taskId, {
      kind: "unknown",
      connection: entry.name,
      change: "withdrawn",
      actions: actionsWords(entry),
      by,
    });
  }

  /**
   * Bring every entry back in line with what is connected now: one ends with
   * its connection replaced or removed, its mark taken off, its Use on
   * leaving the task's project out, and an action it names ends when the
   * action changed or is Off. Each ending is a timeline line and an audit event.
   */
  reconcile(): void {
    const host = this.options.host;
    if (!host) return;
    const rows = this.options.rows();
    for (const taskId of host.holders()) {
      const kept = host.entries(taskId);
      const next: TaskReachEntry[] = [];
      for (const entry of kept) {
        const row = rows.find((other) => other.ref === entry.connection);
        const why = row ? this.stale(taskId, row, entry) : WHY.removed;
        if (!why) {
          const lost = row && this.lostIn(row, entry);
          if (lost && lost.names.length > 0) this.revokeLost(taskId, row, lost.names);
          next.push(lost ? lost.entry : entry);
          continue;
        }
        if ("rest" in why) {
          next.push(why.rest);
          if (row) {
            this.revokeBeyond(taskId, row, why.rest);
            this.said(taskId, row, "narrowed", why.rest, "host", why.words);
          }
          continue;
        }
        host.revoke(taskId, entry.connection, () => false);
        this.ended(taskId, entry, row?.binding.kind ?? "unknown", why);
      }
      if (next.length !== kept.length || next.some((entry, index) => entry !== kept[index]))
        host.set(taskId, next);
    }
  }

  /**
   * An all or reads entry reaches an action only while it is on and available. The interval it was not is
   * recorded as an identity for that action, and its return ends that identity for a new one, so a call
   * taken before any interval never runs after it, however many there are. An action that left the
   * connection and is tracked in `returned` counts as one that left.
   */
  private lostIn(
    row: Row,
    entry: TaskReachEntry,
  ): { entry: TaskReachEntry; names: string[] } | undefined {
    if (entry.actions.kind === "named") return undefined;
    const held = entry.returned ?? {};
    const out = (name: string) => !ownId(held, name)?.startsWith(LOST);
    const lost = row.connection.actions
      .filter(
        (spec) =>
          covers(entry, spec) && (this.off(row, spec) || spec.unavailable) && out(spec.name),
      )
      .map((spec) => spec.name);
    const gone = Object.keys(held).filter(
      (name) => out(name) && !row.connection.actions.some((spec) => spec.name === name),
    );
    const back = row.connection.actions
      .filter(
        (spec) =>
          covers(entry, spec) &&
          !this.off(row, spec) &&
          !spec.unavailable &&
          ownId(held, spec.name)?.startsWith(LOST),
      )
      .map((spec) => spec.name);
    // Every covered action is tracked from the first read (an empty id changes no held grant), so one that
    // later leaves the connection is seen to have left and returns under a new identity.
    const tracked = row.connection.actions
      .filter((spec) => covers(entry, spec) && ownId(held, spec.name) === undefined)
      .map((spec) => spec.name);
    if (lost.length + gone.length + back.length + tracked.length === 0) return undefined;
    const returned = { ...held };
    for (const name of tracked) putId(returned, name, "");
    for (const name of [...lost, ...gone]) putId(returned, name, `${LOST}${randomUUID()}`);
    for (const name of back) putId(returned, name, randomUUID());
    return { entry: { ...entry, returned }, names: [...lost, ...gone] };
  }

  private revokeLost(taskId: string, row: Row, names: readonly string[]): void {
    this.options.host?.revoke(taskId, row.ref, (action) => !names.includes(action));
  }

  /** Why an entry no longer holds, or the entry as it holds now when only some actions ended. */
  private stale(
    taskId: string,
    row: Row,
    entry: TaskReachEntry,
  ): SaidPart | { rest: TaskReachEntry; words: SaidPart } | undefined {
    if (this.marked(row) !== true) return WHY.notMarked;
    if (!this.live(row, entry)) return WHY.recovered;
    if (this.options.useOn.refused({ kind: "task", taskId }, row)) return WHY.project;
    if (entry.actions.kind !== "named") return undefined;
    const holds = entry.actions.actions.filter((action) => {
      const spec = row.connection.actions.find((at) => at.name === action.name);
      return (
        spec && !row.settings.off?.includes(spec.name) && signatureHolds(spec, action.signature)
      );
    });
    if (holds.length === entry.actions.actions.length) return undefined;
    if (holds.length === 0) return WHY.allChanged;
    return {
      rest: { ...entry, actions: { kind: "named", actions: holds } },
      words: WHY.someChanged,
    };
  }

  private end(ref: string, why: SaidPart, only: (taskId: string) => boolean): void {
    const host = this.options.host;
    if (!host) return;
    for (const taskId of host.holders()) {
      if (!only(taskId)) continue;
      const kept = host.entries(taskId);
      const gone = kept.filter((entry) => entry.connection === ref);
      if (gone.length === 0) continue;
      host.set(
        taskId,
        kept.filter((entry) => entry.connection !== ref),
      );
      host.revoke(taskId, ref, () => false);
      for (const entry of gone)
        this.ended(
          taskId,
          entry,
          this.options.rows().find((r) => r.ref === ref)?.binding.kind ?? "unknown",
          why,
        );
    }
  }

  /** A closed task's entries end with it: one line and one audit event for each. */
  closed(taskId: string, entries: readonly TaskReachEntry[]): void {
    const rows = this.options.rows();
    for (const entry of entries) {
      const kind = rows.find((r) => r.ref === entry.connection)?.binding.kind;
      this.ended(taskId, entry, kind ?? "unknown", { m: "timelineReachWhyClosed" });
    }
  }

  private ended(taskId: string, entry: TaskReachEntry, kind: string, why: SaidPart): void {
    const host = this.options.host;
    host?.note(taskId, said("timelineReachEnded", { name: entry.name, why }));
    host?.audit(taskId, {
      kind,
      connection: entry.name,
      change: "ended",
      actions: actionsWords(entry),
      by: "host",
    });
  }

  private said(
    taskId: string,
    row: Row,
    change: "given" | "narrowed" | "withdrawn",
    entry: TaskReachEntry,
    by: TaskReachBy | "host",
    why: Why,
  ): void {
    const host = this.options.host;
    const who = WHO[by];
    const how: Said =
      change === "withdrawn"
        ? said("timelineReachWithdrew", { who, name: entry.name, why })
        : said(change === "given" ? "timelineReachGave" : "timelineReachNarrowed", {
            who,
            name: entry.name,
            actions: actionsPart(entry),
            why,
          });
    host?.note(taskId, how);
    host?.audit(taskId, {
      kind: row.binding.kind,
      connection: entry.name,
      change,
      actions: actionsWords(entry),
      by,
    });
  }
}
