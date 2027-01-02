import { savedUseOn, usedOn } from "@shared/accountUseOn";
import { unchosenSettingsWords } from "@shared/integrationActions";
import type { IntegrationKind, IntegrationView } from "@shared/integrations";
import { integrationTakesUseOn } from "@shared/integrations";
import { reservingRows } from "./addReservation";

export { reserveNewRow } from "./addReservation";

import type { IntegrationAnswer, IntegrationCaller } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { isPanelConnectionId } from "./providers/panelOffers";
import { type IntegrationListen, IntegrationRefusal } from "./serviceTypes";
import type { IntegrationSettingsStore, SavedUseOn } from "./store";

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
 * be any; `unchosen` for a connection just added, which serves no work until
 * the captain picks All projects or some projects.
 */
export type ConnectionUseOn = readonly string[] | undefined | "unread" | "unchosen";

/** Whether work from `caller` may reach a connection of `kind` whose Use on is `useOn`. */
export function servedUnderUseOn(
  kind: IntegrationKind,
  useOn: ConnectionUseOn,
  caller: UseOnCaller,
): boolean {
  // A code host's connection is where its projects live: Use on never cuts a project off from it.
  if (!integrationTakesUseOn(kind)) return true;
  if (caller === "panel") return true;
  if (useOn === "unread" || useOn === "unchosen") return false;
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
 * The refusal a connection just added gets from every caller but a panel,
 * until the captain chooses its Use on.
 */
export function refusalUnchosen(name: string): IntegrationAnswer {
  return {
    // i18n-exempt: words served to the first mate and the crew, which stay English
    text: `Not run: ${name} was just added and serves no project until the captain chooses its Use on, All projects or some projects, in Settings → Integrations.`,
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
      /** Takes a connection back out when its first Use on could not be saved. */
      discard: (id: string) => Promise<unknown>;
    },
  ) {}

  /**
   * Each running add door and the ids of the rows it reserved: a provider
   * names a new row's id before it saves it (`reserve`), so a row belongs to
   * exactly the door that reserved it, whatever other doors overlap or reuse.
   */
  private readonly doors = new Set<{ before: ReadonlySet<string>; ids: Set<string> }>();
  /** Rows already marked, so a later look never marks one again after the captain chose. */
  private readonly marked = new Set<string>();

  /**
   * Whether the connection came in under an add that has not finished
   * recording its first choice (a saved list still wins over this): it is not among the connections written to
   * `use-on-pending.json` before that add saved anything. A row has its
   * `unchosen` entry before its provider saves it (`reserve`); this list is
   * what keeps a row unchosen when it has none, such as one an older build or
   * an interruption saved, and where the entry is later lost or unreadable.
   */
  private awaiting(id: string): boolean {
    const before = this.options.store.readUseOnPending();
    return before !== undefined && !before.has(id) && !isPanelConnectionId(id);
  }

  /**
   * Runs one of the app's add doors (an add, a sign-in): a connection it adds
   * serves no project until the captain chooses its Use on
   * (docs/integrations.md, "Use on"). The connections there are now are saved
   * first, so an add that cannot save them never starts and nothing is added.
   * `markNew` runs before each push, so the window never sees the new row
   * unmarked. A sign-in again on a row that was there keeps the limit it has.
   * Doors may overlap; the first to begin saves the list and the last to
   * finish settles it.
   */
  async addingDoor<R>(door: () => Promise<R>): Promise<R> {
    const own = {
      before: new Set(this.options.rows().map((row) => row.connection.id)) as ReadonlySet<string>,
      ids: new Set<string>(),
    };
    this.begin(own.before);
    this.doors.add(own);
    try {
      const done = await reservingRows((kind, id) => this.reserve(own, kind, id), door);
      this.markNew();
      await this.discardUnwritten(own);
      return done;
    } finally {
      this.doors.delete(own);
      this.dropReserved(own);
      if (this.doors.size === 0) this.settle(false);
    }
  }

  /**
   * Saves the row's `unchosen` entry before its provider saves the row, where
   * the prior reader honors it, so a row never exists without it. Where the
   * entry cannot be saved the add stops here, with nothing saved, and can be
   * tried again.
   */
  private reserve(own: { ids: Set<string> }, kind: IntegrationKind, id: string): void {
    if (!integrationTakesUseOn(kind) || isPanelConnectionId(id)) return;
    const all = this.options.store.readUseOn();
    try {
      if (!all) throw new Error("use-on.json cannot be read");
      all[id] = "unchosen";
      this.options.store.writeUseOn(all);
    } catch {
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        "Nothing was added: the app could not save where a new connection may be used, so it did not start.",
      );
    }
    own.ids.add(id);
  }

  /** A reserved id whose provider never saved its row leaves no entry behind. */
  private dropReserved(own: { ids: ReadonlySet<string> }): void {
    const present = new Set(this.options.rows().map((row) => row.connection.id));
    for (const id of own.ids) if (!present.has(id)) this.forget(id);
  }

  private begin(before: ReadonlySet<string>): void {
    if (this.doors.size > 0) return;
    try {
      // What an interrupted add left unrecorded is recorded first, and a row still waiting for its first
      // choice stays out of the list, so the list below never forgets it.
      this.settle(true);
      const waiting = new Set(this.owedFirstChoice());
      this.options.store.writeUseOnPending([...before].filter((id) => !waiting.has(id)));
    } catch {
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        "Nothing was added: the app could not save where a new connection may be used, so it did not start.",
      );
    }
  }

  /**
   * Rows that came in under an add and have no entry, or a recovered `unread`
   * one, in a readable record get the unchosen one. The list of what was
   * there before stays until every such row has the captain's first choice,
   * and goes then; where the record cannot take an entry it stays too, and
   * with it the row's refusal. `strict` throws on that, so a new add does
   * not start over a row still owed.
   */
  private settle(strict: boolean): void {
    try {
      const before = this.options.store.readUseOnPending();
      if (!before) return;
      const all = this.options.store.readUseOn();
      const owed = this.options
        .rows()
        .filter(
          (row) =>
            integrationTakesUseOn(row.binding.kind) &&
            this.awaiting(row.connection.id) &&
            (all?.[row.connection.id] === undefined || all[row.connection.id] === "unread"),
        );
      if (owed.length > 0) {
        if (!all) throw new Error("use-on.json cannot be read");
        for (const row of owed) all[row.connection.id] = "unchosen";
        this.options.store.writeUseOn(all);
      }
      // The list is the record of a first choice the captain has not made, so it stays until each is made.
      if (this.owedFirstChoice().length === 0) this.options.store.writeUseOnPending(undefined);
    } catch (error) {
      if (strict) throw error;
    }
  }

  /** The rows that came in under an add and still wait for the captain's first choice. */
  private owedFirstChoice(): string[] {
    const all = this.options.store.readUseOn();
    return this.options
      .rows()
      .filter((row) => {
        const entry = all?.[row.connection.id];
        return (
          integrationTakesUseOn(row.binding.kind) &&
          this.awaiting(row.connection.id) &&
          (entry === undefined || entry === "unread" || entry === "unchosen")
        );
      })
      .map((row) => row.connection.id);
  }

  /**
   * A first choice, once saved, leaves the saved list: the row joins it, so a
   * record that later cannot be read never makes it unchosen again, and the
   * list goes when no row waits. Best effort: the choice itself is saved.
   */
  private leaveFirstChoice(id: string): void {
    try {
      const before = this.options.store.readUseOnPending();
      if (before && !before.has(id)) this.options.store.writeUseOnPending([...before, id]);
      if (this.owedFirstChoice().length === 0) this.options.store.writeUseOnPending(undefined);
    } catch {
      // The entry already says what the captain chose.
    }
  }

  /**
   * Takes back only a row this door reserved that the readable list still
   * omits and that has no entry: the entry is written before the provider saves, so this is a
   * row whose entry was lost, and an All projects the captain saved meanwhile stands. An
   * overlapping door's unfinished row is left to that door. A row that cannot be taken
   * out stays saved and stays refused as unchosen, through a restart only
   * while the saved list (`awaiting`) can still be read, until the captain chooses.
   */
  private async discardUnwritten(own: { ids: ReadonlySet<string> }): Promise<void> {
    const all = this.options.store.readUseOn();
    const lost = this.options
      .rows()
      .filter(
        (row) =>
          integrationTakesUseOn(row.binding.kind) &&
          own.ids.has(row.connection.id) &&
          this.awaiting(row.connection.id) &&
          all?.[row.connection.id] === undefined,
      );
    if (lost.length === 0) return;
    const kept: string[] = [];
    const removed: string[] = [];
    for (const row of lost) {
      const id = row.connection.id;
      const name = this.options.rowName(row);
      await this.options.discard(id).catch(() => undefined);
      if (this.options.rows().some((other) => other.connection.id === id)) kept.push(name);
      else removed.push(name);
    }
    const said = (names: string[]) => names.join(", ");
    throw new IntegrationRefusal(
      // i18n-exempt: a refusal the first mate reads, which stays English
      kept.length === 0
        ? `${said(removed)} was not added: the app could not save where it may be used, so it was taken back out.`
        : `${said(kept)} could not be taken back out after the app failed to save where it may be used: it stays saved but serves no project until the captain chooses its Use on in Settings → Integrations${removed.length ? `; ${said(removed)} was taken back out` : ""}.`,
    );
  }

  /** Refuses the first mate's Use on for a connection whose first choice is still the captain's. */
  refuseUnchosen(id: string): void {
    const row = this.options.rows().find((entry) => entry.connection.id === id);
    if (row && this.of(row) === "unchosen")
      throw new IntegrationRefusal(unchosenSettingsWords(this.options.rowName(row)));
  }

  /** Marks, once, each row that appeared since a running add door began. */
  markNew(): void {
    const rows = this.options.rows();
    const present = new Set(rows.map((row) => row.connection.id));
    for (const id of this.marked) if (!present.has(id)) this.marked.delete(id);
    if (this.doors.size === 0) return;
    for (const row of rows) {
      const id = row.connection.id;
      if (isPanelConnectionId(id)) continue;
      const owned = [...this.doors].some((d) => d.ids.has(id));
      if (this.marked.has(id) || !owned) continue;
      this.marked.add(id);
      this.markUnchosen(row);
    }
  }

  /** The connection's Use on as saved now (`IntegrationSettingsStore.readUseOn`). */
  of(row: Row): ConnectionUseOn {
    const id = row.connection.id;
    const all = this.options.store.readUseOn();
    const awaiting = this.awaiting(id);
    if (all === undefined) return awaiting ? "unchosen" : "unread";
    const saved = all[id];
    // A row that came in under an add has no choice until it has a list or its entry has gone with an All projects save.
    if (awaiting && (saved === undefined || saved === "unread")) return "unchosen";
    return saved;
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
    if (servedUnderUseOn(row.binding.kind, useOn, who)) return undefined;
    if (useOn === "unchosen") return refusalUnchosen(this.options.rowName(row));
    return refusalUnderUseOn(this.options.rowName(row), who, useOn === "unread");
  }

  /** What a row's view carries of its Use on. */
  view(row: Row): Pick<IntegrationView, "takesUseOn" | "useOn" | "useOnUnread" | "useOnUnchosen"> {
    if (!integrationTakesUseOn(row.binding.kind)) return {};
    const useOn = this.of(row);
    if (useOn === "unread") return { takesUseOn: true, useOnUnread: true };
    if (useOn === "unchosen") return { takesUseOn: true, useOnUnchosen: true };
    return useOn ? { takesUseOn: true, useOn: [...useOn] } : { takesUseOn: true };
  }

  /** A connection's Use on as a rule's save and look read it; nothing while every project may use it. */
  listen(row: Row): Pick<IntegrationListen, "useOn"> {
    const useOn = this.of(row);
    if (useOn === undefined || !integrationTakesUseOn(row.binding.kind)) return {};
    return { useOn };
  }

  /**
   * A connection just added serves no project until the captain picks
   * (`save`). Its entry replaces nothing: a new row has none. The entry is
   * the older-readable record of that; where it cannot be written, the list
   * saved before the add (`awaiting`) still keeps the row unchosen, and the
   * door takes the row back out (`discardUnwritten`).
   */
  markUnchosen(row: Row): void {
    if (!integrationTakesUseOn(row.binding.kind)) return;
    const id = row.connection.id;
    const all = this.options.store.readUseOn();
    // A rebuilt record marks a row it cannot place `unread`, which the first mate may still settle.
    if (!all || (all[id] !== undefined && all[id] !== "unread")) return;
    all[id] = "unchosen";
    try {
      this.options.store.writeUseOn(all);
    } catch {
      // Left to the saved list and the door's take-back.
    }
  }

  /**
   * Save a connection's Use on: null is All projects. A code host's
   * connection and the inbox take none. While the saved record cannot be read, saving
   * starts it again with every other connection that takes Use on marked
   * `unread`, so each stays refused until it is saved too, and a connection
   * that came in under an add marked unchosen.
   *
   * The first choice of a connection that came in under an add is one
   * durable outcome either way. A list is the entry, and it wins over the
   * saved list of what was there before. All projects adds the row to that
   * list while its entry still refuses it, then drops the entry: a failure
   * of the second write, or an interruption between, leaves it refused as
   * unchosen on both readers and the save failed. `configure` calls it after
   * its other settings are written, so a failure of those never reports a
   * failed save of a choice that took.
   */
  save(row: Row, projects: readonly string[] | null): void {
    this.assertTakes(row);
    this.saveEntry(row, projects);
  }

  /**
   * A patch that carries only Use on saves it and nothing else, so no write of
   * other settings sits beside the choice. A patch that carries more has only
   * its kind checked here, so a code host's or the inbox's refusal never leaves
   * a pause or a rename applied; a later failure to write the scope still
   * leaves those applied, since its scope is saved last (`save`).
   */
  saveAlone(
    row: Row,
    patch: { useOn?: readonly string[] | null } & Record<string, unknown>,
  ): boolean {
    if (patch.useOn === undefined) return false;
    this.assertTakes(row);
    if (!Object.entries(patch).every(([key, value]) => key === "useOn" || value === undefined))
      return false;
    this.saveEntry(row, patch.useOn);
    return true;
  }

  private assertTakes(row: Row): void {
    if (!integrationTakesUseOn(row.binding.kind))
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        row.binding.kind === "inbox"
          ? `${this.options.rowName(row)} takes no Use on: its rule belongs to no project, so a limit would stop it.`
          : `${this.options.rowName(row)} is where projects live, so every project on it keeps reaching it; it takes no Use on.`,
      );
  }

  private saveEntry(row: Row, projects: readonly string[] | null): void {
    const id = row.connection.id;
    const all: Record<string, SavedUseOn> =
      this.options.store.readUseOn() ??
      Object.fromEntries(
        this.options
          .rows()
          .filter((other) => integrationTakesUseOn(other.binding.kind))
          .map((other) => [
            other.connection.id,
            this.awaiting(other.connection.id) ? ("unchosen" as const) : ("unread" as const),
          ]),
      );
    const saved = savedUseOn(projects);
    if (saved) {
      all[id] = saved;
      this.options.store.writeUseOn(all);
      this.leaveFirstChoice(id);
      return;
    }
    // A row that came in under an add keeps the denial its readers honor until the one write that drops it:
    // it is made `unchosen` (a rebuilt record may hold `unread`, or nothing) and joins the saved list first.
    // A failure before that write changes nothing the captain's choice depends on, and one after it
    // leaves the row refused as unchosen with the save failed.
    const before = this.options.store.readUseOnPending();
    if (before && !before.has(id)) {
      if (all[id] !== "unchosen" || !this.options.store.readUseOn()) {
        all[id] = "unchosen";
        this.options.store.writeUseOn(all);
      }
      this.options.store.writeUseOnPending([...before, id]);
    } else if (all[id] === undefined) return;
    delete all[id];
    this.options.store.writeUseOn(all);
    this.leaveFirstChoice(id);
  }

  /**
   * A removed connection's Use on goes with it; a connection added later
   * under its id is a new one, unchosen when an add door brings it. The list
   * saved before an add is left as it is, so a row that survives its removal
   * stays unchosen.
   */
  forget(id: string): void {
    // A row that survived its removal keeps its entry, and the denial with it;
    // so does an id a running add has reserved for its replacement, which a late removal of the old row must not erase.
    if (this.options.rows().some((row) => row.connection.id === id)) return;
    if ([...this.doors].some((door) => door.ids.has(id))) return;
    this.marked.delete(id);
    const useOn = this.options.store.readUseOn();
    if (!useOn?.[id]) return;
    delete useOn[id];
    this.options.store.writeUseOn(useOn);
  }
}

/** The row's view says Use on limits it: a list, an unread record or no choice yet. */
export const limitedByUseOn = (view: {
  useOn?: unknown;
  useOnUnread?: unknown;
  useOnUnchosen?: unknown;
}): boolean => Boolean(view.useOn || view.useOnUnread || view.useOnUnchosen);
