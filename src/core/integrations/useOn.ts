import { savedUseOn, usedOn } from "@shared/accountUseOn";
import type { IntegrationKind, IntegrationView } from "@shared/integrations";
import { integrationTakesUseOn } from "@shared/integrations";
import type { IntegrationAnswer, IntegrationCaller, TaskCaller } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { type IntegrationListen, IntegrationRefusal } from "./serviceTypes";
import { type IntegrationSettingsStore, type SavedUseOn, USE_ON_PIN_PREFIX } from "./store";

/**
 * Use on for a connection (docs/integrations.md, "Use on"; INF-14501's
 * approved plan, part 4): the projects whose work may reach it, kept by
 * connection id in `use-on.json`, as its pause and action switches are, so a
 * new command or sign-in on the same row keeps its limit. Absent is All projects, as on every
 * connection saved before the setting; a list is Selected projects. The one
 * rule is `usedOn` (`src/shared/accountUseOn.ts`), the same one AI accounts
 * follow.
 */

/**
 * Who a caller is for Use on: a task's project, null for work tied to no
 * project (the first mate's own seat, a task with no row), and `panel` for a
 * panel, which reaches only what the captain allowed on its own card
 * (docs/personal-panels.md) and keeps that Allow.
 */
export type UseOnCaller = string | null | "panel";

/**
 * The connection's Use on as it holds now: `unread` while `use-on.json`
 * cannot be read, which serves no work at all, since a limit it held could
 * be any.
 */
export type ConnectionUseOn = readonly string[] | undefined | "unread";

/** Whether work from `caller` may reach a connection of `kind` whose Use on is `useOn`. */
export function servedUnderUseOn(
  kind: IntegrationKind,
  useOn: ConnectionUseOn,
  caller: UseOnCaller,
): boolean {
  // A code host's connection is where its projects live: Use on never cuts a project off from it.
  if (!integrationTakesUseOn(kind)) return true;
  if (caller === "panel") return true;
  if (useOn === "unread") return false;
  return usedOn(useOn, caller);
}

/** The caller's project, read once per check (`IntegrationsServiceOptions.projectOf`). */
export function callerForUseOn(
  caller: IntegrationCaller,
  projectOf: ((taskId: string) => string | null) | undefined,
): UseOnCaller {
  if (caller.kind === "panel") return "panel";
  if (caller.kind === "firstmate") return null;
  return projectOf?.(caller.taskId) ?? null;
}

/**
 * The refusal a call outside the connection's Use on gets, naming the
 * setting and where the captain changes it, before any rule or yes is read.
 */
export function refusalUnderUseOn(
  name: string,
  caller: UseOnCaller,
  unread: boolean,
): IntegrationAnswer {
  return {
    // i18n-exempt: words served to the first mate and the crew, which stay English
    text: unread
      ? `Not run: the app could not read which projects may use ${name}, so it serves no work until the captain sets its Use on again in Settings → Integrations.`
      : caller === null
        ? `Not run: ${name}'s Use on lists only some projects, and work tied to no project, such as the first mate's own chat or a task with no project, reaches only connections on All projects. The captain changes Use on in Settings → Integrations.`
        : `Not run: ${name}'s Use on leaves out this task's project, so no rule or approval lets this task reach it. The captain changes Use on in Settings → Integrations.`,
    refused: "refused",
  };
}

/**
 * A task as a caller. `via` is the computer whose work link carries its calls;
 * absent is the home's own channel, which a pinned connection refuses.
 */
export function taskCaller(taskId: string, via?: string): TaskCaller {
  return via ? { kind: "task", taskId, via } : { kind: "task", taskId };
}

/**
 * Where the home records a task to run and what a pinned computer is called
 * (docs/integrations.md, "Use on"): `of` is the paired computer a task's
 * conversation is placed on, null for a task running on the home itself.
 */
export type PinPlacement = {
  of: (taskId: string) => string | null;
  name: (computer: string) => string | undefined;
  /** Whether that computer runs work now; absent where every named computer does. */
  takesWork?: (computer: string) => boolean;
};

/**
 * The refusal a call outside a connection's pin gets, naming the pin before
 * any rule or yes is read.
 */
export function refusalUnderPin(
  name: string,
  computer: string,
  caller: IntegrationCaller,
  placedOn: string | null | undefined,
): IntegrationAnswer {
  // i18n-exempt: words served to the first mate and the crew, which stay English
  const pin = `Not run: ${name} is pinned to tasks running on ${computer}, and answers a task only through that computer's work link.`;
  const why =
    caller.kind !== "task"
      ? // i18n-exempt: words served to the first mate and the crew, which stay English
        " Work tied to no task, such as the first mate's own chat, is refused."
      : placedOn === undefined || placedOn === null
        ? // i18n-exempt: words served to the first mate and the crew, which stay English
          " This task does not run on a paired computer."
        : // i18n-exempt: words served to the first mate and the crew, which stay English
          " This call did not come through that computer's work link, or the task runs on another computer.";
  return {
    // i18n-exempt: words served to the first mate and the crew, which stay English
    text: `${pin}${why} The captain changes the pin in Settings → Integrations.`,
    refused: "refused",
  };
}

/**
 * The roster's words on a connection limited by Use on, which the first
 * mate and a crewmate in a listed project both read: said once in the first
 * mate's roster line, and on each limited row's entry.
 */
export const USE_ON_ROSTER_WORDS =
  // i18n-exempt: words served to the first mate and the crew, which stay English
  "A connection limited by Use on lists only some projects: work in one of them reaches it, and other work, the first mate's own chat and a rule with no project included, is refused.";

/** The roster's words on a pinned connection, said once in the first mate's line and on each pinned row. */
export const ONLY_ON_ROSTER_WORDS =
  // i18n-exempt: words served to the first mate and the crew, which stay English
  "A connection pinned to a computer answers only tasks running on that computer, through its work link: the first mate's own chat, a task on any other computer and a task on this one are refused.";

/**
 * Use on as the integrations service reads and saves it, one connection at a
 * time; `IntegrationsService` is still the file's one writer, through here.
 */
export class ConnectionUseOnGate {
  constructor(
    private readonly options: {
      store: IntegrationSettingsStore;
      projectOf?: (taskId: string) => string | null;
      rowName: (row: Row) => string;
      rows: () => Row[];
      placement?: PinPlacement;
    },
  ) {}

  /** The connection's Use on as saved now (`IntegrationSettingsStore.readUseOn`). */
  of(row: Row): ConnectionUseOn {
    const all = this.options.store.readUseOn();
    return all === undefined ? "unread" : all[row.connection.id];
  }

  /**
   * Why this caller's work may not reach the connection, read fresh at each
   * step; undefined when it may. `project` stands in for the caller's own
   * when a rule's project speaks for the first mate.
   */
  refused(
    caller: IntegrationCaller,
    row: Row,
    project?: string | null,
  ): IntegrationAnswer | undefined {
    const who = project !== undefined ? project : callerForUseOn(caller, this.options.projectOf);
    const useOn = this.of(row);
    if (!servedUnderUseOn(row.binding.kind, useOn, who))
      return refusalUnderUseOn(this.options.rowName(row), who, useOn === "unread");
    return this.pinRefused(caller, row);
  }

  /**
   * The answer of an await, read only while this caller is still let through
   * and held back when a pin or Use on saved while it ran now refuses it, so
   * no ask is kept from a route the pin refuses.
   */
  async settled<T>(
    caller: IntegrationCaller,
    row: Row,
    work: () => Promise<T>,
  ): Promise<T | { refused: IntegrationAnswer }> {
    const early = this.refused(caller, row);
    if (early) return { refused: early };
    const answer = await work();
    const late = this.refused(caller, row);
    return late ? { refused: late } : answer;
  }

  /** The computer a connection is pinned to, if any: tasks running there alone reach it. */
  pinOf(row: Row): string | undefined {
    return integrationTakesUseOn(row.binding.kind) ? this.pinOfId(row.connection.id) : undefined;
  }

  /** The saved pin of a connection id, read from the saved record alone, so a recheck after an await reads no connections. */
  private pinOfId(id: string): string | undefined {
    const pin = this.options.store.readUseOn()?.[`${USE_ON_PIN_PREFIX}${id}`];
    return Array.isArray(pin) ? pin[0] : undefined;
  }

  /**
   * A pinned connection answers a task only through its computer's work link
   * and only while the home's own record places that task there; the first
   * mate, an unplaced task and the same task id through the home's own channel
   * are refused. A panel keeps its own Allow, as Use on leaves it.
   */
  private pinRefused(caller: IntegrationCaller, row: Row): IntegrationAnswer | undefined {
    const pin = this.pinOf(row);
    if (pin === undefined || caller.kind === "panel") return undefined;
    const placedOn = caller.kind === "task" ? this.options.placement?.of(caller.taskId) : undefined;
    if (caller.kind === "task" && placedOn === pin && caller.via === pin) return undefined;
    return refusalUnderPin(
      this.options.rowName(row),
      this.options.placement?.name(pin) ?? pin,
      caller,
      placedOn,
    );
  }

  /** The roster line's fact on a limited or pinned row. */
  fact(view: Pick<IntegrationView, "useOn" | "useOnUnread" | "onlyOn">): string | undefined {
    // i18n-exempt: words served to the first mate, which stay English
    const limited = view.useOn || view.useOnUnread ? "limited by Use on" : undefined;
    // i18n-exempt: words served to the first mate, which stay English
    const pinned = view.onlyOn ? `pinned to ${this.pinName(view.onlyOn)}` : undefined;
    return [limited, pinned].filter(Boolean).join(", ") || undefined;
  }

  /** What a roster entry says of its Use on and its pin. */
  entryWords(view: Pick<IntegrationView, "useOn" | "useOnUnread" | "onlyOn">) {
    return {
      ...(view.useOn || view.useOnUnread ? { useOn: USE_ON_ROSTER_WORDS } : {}),
      ...(view.onlyOn ? { onlyOn: this.pinName(view.onlyOn) } : {}),
    };
  }

  /** The words said once after the roster line, for the limits any row has. */
  notes(views: readonly Pick<IntegrationView, "useOn" | "useOnUnread" | "onlyOn">[]): string[] {
    return [
      views.some((view) => view.useOn || view.useOnUnread) ? USE_ON_ROSTER_WORDS : "",
      views.some((view) => view.onlyOn) ? ONLY_ON_ROSTER_WORDS : "",
    ];
  }

  /** A pinned computer by the name it joined under, its id if it is no longer paired. */
  private pinName(computer: string): string {
    return this.options.placement?.name(computer) ?? computer;
  }

  /** The settings patch's Use on and pin, saved by the one writer. */
  apply(row: Row, patch: { useOn?: readonly string[] | null; onlyOn?: string | null }): void {
    // Checked before either is written, so a refused pin leaves project access as it was.
    if (patch.onlyOn !== undefined) this.checkPin(row, patch.onlyOn);
    if (patch.useOn !== undefined) this.checkTakes(row);
    // One snapshot and one replacement, so a failed write leaves neither change.
    const all = this.snapshot();
    if (patch.useOn !== undefined) this.setUseOn(all, row, patch.useOn);
    if (patch.onlyOn !== undefined) this.setPin(all, row, patch.onlyOn);
    if (patch.useOn !== undefined || patch.onlyOn !== undefined) this.options.store.writeUseOn(all);
  }

  /** What a row's view carries of its Use on. */
  view(
    row: Row,
  ): Pick<IntegrationView, "takesUseOn" | "useOn" | "useOnUnread" | "onlyOn" | "canPin"> {
    if (!integrationTakesUseOn(row.binding.kind)) return {};
    const useOn = this.of(row);
    const onlyOn = this.pinOf(row);
    const pinned = { canPin: true as const, ...(onlyOn ? { onlyOn } : {}) };
    if (useOn === "unread") return { takesUseOn: true, useOnUnread: true, ...pinned };
    return useOn
      ? { takesUseOn: true, useOn: [...useOn], ...pinned }
      : { takesUseOn: true, ...pinned };
  }

  /** A connection's Use on as a rule's save and look read it; no project list while every project may use it, and a connection that can be pinned carries its pin check even while all projects may use it. */
  listen(row: Row): Pick<IntegrationListen, "useOn" | "pinnedTo" | "pinnedNow"> {
    const useOn = this.of(row);
    const pin = this.pinOf(row);
    return {
      ...(useOn === undefined || !integrationTakesUseOn(row.binding.kind) ? {} : { useOn }),
      ...(pin ? { pinnedTo: this.pinName(pin) } : {}),
      ...(integrationTakesUseOn(row.binding.kind)
        ? { pinnedNow: () => this.pinOfId(row.connection.id) !== undefined }
        : {}),
    };
  }

  /**
   * Save a connection's Use on: null is All projects. A code host's
   * connection and the inbox take none. While the saved record cannot be read, saving
   * starts it again with every other connection that takes Use on marked
   * `unread`, so each stays refused until it is saved too.
   */
  save(row: Row, projects: readonly string[] | null): void {
    this.apply(row, { useOn: projects });
  }

  private checkTakes(row: Row): void {
    if (!integrationTakesUseOn(row.binding.kind))
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        row.binding.kind === "inbox"
          ? `${this.options.rowName(row)} takes no Use on: its rule belongs to no project, so a limit would stop it.`
          : `${this.options.rowName(row)} is where projects live, so every project on it keeps reaching it; it takes no Use on.`,
      );
  }

  /** The saved record to change, or a new one with every connection that takes Use on `unread` when it cannot be read. */
  private snapshot(): Record<string, SavedUseOn> {
    return (
      this.options.store.readUseOn() ??
      Object.fromEntries(
        this.options
          .rows()
          .filter((other) => integrationTakesUseOn(other.binding.kind))
          .map((other) => [other.connection.id, "unread" as const]),
      )
    );
  }

  private setUseOn(all: Record<string, SavedUseOn>, row: Row, projects: readonly string[] | null) {
    const saved = savedUseOn(projects);
    if (saved) all[row.connection.id] = saved;
    else delete all[row.connection.id];
  }

  /**
   * Pin a connection to tasks running on one paired computer, or null to
   * lift the pin, in the same file as Use on. An unreadable file starts again
   * as `save` does, so the connection stays refused until its Use on is saved.
   */
  savePin(row: Row, computer: string | null): void {
    this.apply(row, { onlyOn: computer });
  }

  /** Refuses a pin the connection or the computer cannot take; clearing one is always allowed on a kind that takes it. */
  private checkPin(row: Row, computer: string | null): void {
    if (!integrationTakesUseOn(row.binding.kind))
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        `${this.options.rowName(row)} takes no Use on, so it takes no pin to a computer.`,
      );
    if (
      computer !== null &&
      (this.options.placement?.name(computer) === undefined ||
        this.options.placement.takesWork?.(computer) === false)
    )
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        `${computer} is not a paired computer that runs work, so ${this.options.rowName(row)} cannot be pinned to it.`,
      );
  }

  private setPin(all: Record<string, SavedUseOn>, row: Row, computer: string | null) {
    const key = `${USE_ON_PIN_PREFIX}${row.connection.id}`;
    if (computer === null) delete all[key];
    else all[key] = [computer];
  }

  /** A removed connection's Use on goes with it; one added later is on All projects until set. */
  forget(id: string): void {
    const useOn = this.options.store.readUseOn();
    const pin = `${USE_ON_PIN_PREFIX}${id}`;
    if (!useOn || (!useOn[id] && !useOn[pin])) return;
    delete useOn[id];
    delete useOn[pin];
    this.options.store.writeUseOn(useOn);
  }
}
