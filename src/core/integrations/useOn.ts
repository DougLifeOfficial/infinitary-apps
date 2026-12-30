import { savedUseOn, usedOn } from "@shared/accountUseOn";
import { unchosenSettingsWords } from "@shared/integrationActions";
import type { IntegrationKind, IntegrationView } from "@shared/integrations";
import { integrationTakesUseOn } from "@shared/integrations";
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

  /** Each running add door's connections from before it began: a row missing from one appeared under it. */
  private readonly doors = new Set<ReadonlySet<string>>();
  /** Rows already marked, so a later look never marks one again after the captain chose. */
  private readonly marked = new Set<string>();
  /** Rows whose first Use on could not be saved while the file was readable: the door that added them takes them back out. */
  private readonly unwritten = new Set<string>();
  /** Rows a failed add could not take out, noted by the store (`readUseOnHeld`) while the file could not be read: unchosen until the captain saves. The note is a second, best-effort place, and a prior build ignores it. */
  private held(): Set<string> {
    return new Set(this.options.store.readUseOnHeld());
  }

  /**
   * Runs one of the app's add doors (an add, a sign-in): a connection it adds
   * serves no project until the captain chooses its Use on
   * (docs/integrations.md, "Use on"). `markNew` runs before each push, so the
   * window never sees the new row unmarked. A sign-in again on a row that was
   * there keeps the limit it has. Doors may overlap; each keeps its own start.
   */
  async addingDoor<R>(door: () => Promise<R>): Promise<R> {
    const before: ReadonlySet<string> = new Set(
      this.options.rows().map((row) => row.connection.id),
    );
    this.doors.add(before);
    try {
      const done = await door();
      this.markNew();
      await this.discardUnwritten(before);
      return done;
    } finally {
      this.doors.delete(before);
    }
  }

  /**
   * Rows that appeared under this door and whose first Use on could not be
   * saved are taken back out, so no restart reads a missing entry as All
   * projects, and the add fails saying so. Doors that overlap share this
   * fate, since a row cannot be told apart by which door brought it; rows
   * from before the door stay as they were. A row that cannot be taken out
   * stays saved and refused as unchosen until the captain chooses. Where the
   * record cannot be read that is noted again in `use-on-held.json`, which can
   * fail too; otherwise only memory holds it. The refusal says a restart may
   * forget it.
   */
  private async discardUnwritten(before: ReadonlySet<string>): Promise<void> {
    const lost = this.options.rows().filter((row) => {
      const id = row.connection.id;
      return !before.has(id) && this.unwritten.has(id);
    });
    if (lost.length === 0) return;
    const kept: string[] = [];
    const removed: string[] = [];
    for (const row of lost) {
      const id = row.connection.id;
      const name = this.options.rowName(row);
      await this.options.discard(id).catch(() => undefined);
      if (this.options.rows().some((other) => other.connection.id === id)) {
        this.unwritten.add(id);
        // Taking the row out forgot its note; it is still saved, so it is noted again.
        if (this.options.store.readUseOn() === undefined) this.note(id);
        kept.push(name);
      } else removed.push(name);
    }
    const said = (names: string[]) => names.join(", ");
    throw new IntegrationRefusal(
      // i18n-exempt: a refusal the first mate reads, which stays English
      kept.length === 0
        ? `${said(removed)} was not added: the app could not save where it may be used, so it was taken back out.`
        : `${said(kept)} could not be taken back out after the app failed to save where it may be used: it stays saved but serves no project until the captain chooses its Use on in Settings → Integrations${removed.length ? `; ${said(removed)} was taken back out` : ""}. A restart may forget that it is unchosen.`,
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
      if (this.marked.has(id) || ![...this.doors].some((before) => !before.has(id))) continue;
      this.marked.add(id);
      this.markUnchosen(row);
    }
  }

  /** The connection's Use on as saved now (`IntegrationSettingsStore.readUseOn`). */
  of(row: Row): ConnectionUseOn {
    const id = row.connection.id;
    const all = this.options.store.readUseOn();
    const awaiting = this.unwritten.has(id) || this.held().has(id);
    if (all === undefined) return awaiting ? "unchosen" : "unread";
    // A recovered file names a held row `unread` or not at all; neither is a choice.
    if (awaiting && (all[id] === undefined || all[id] === "unread")) return "unchosen";
    return all[id];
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
   * (`save`). Its entry replaces nothing: a new row has none. When the
   * entry cannot be saved, because the saved record cannot be read or the
   * write fails, no denial can be recorded where an older build reads it, so
   * the row is refused from memory and its door takes it back out
   * (`discardUnwritten`). While the record cannot be read a note of the row
   * is also kept in its own file (`readUseOnHeld`), so a row that could not
   * be taken out stays the captain's to choose through a restart.
   */
  markUnchosen(row: Row): void {
    if (!integrationTakesUseOn(row.binding.kind)) return;
    const id = row.connection.id;
    const all = this.options.store.readUseOn();
    if (all === undefined) {
      this.unwritten.add(id);
      this.note(id);
      return;
    }
    if (all[id] !== undefined) return;
    all[id] = "unchosen";
    try {
      this.options.store.writeUseOn(all);
    } catch {
      // A row the provider already saved must not be reachable: refuse it from memory.
      this.unwritten.add(id);
    }
  }

  /** Notes a row in its own file, which only carries a refused row through a restart. */
  private note(id: string): void {
    try {
      this.options.store.writeUseOnHeld([...new Set([...this.held(), id])]);
    } catch {
      // The row is already refused from memory.
    }
  }

  /**
   * Save a connection's Use on: null is All projects. A code host's
   * connection and the inbox take none. While the saved record cannot be read, saving
   * starts it again with every other connection that takes Use on marked
   * `unread`, so each stays refused until it is saved too.
   */
  save(row: Row, projects: readonly string[] | null): void {
    if (!integrationTakesUseOn(row.binding.kind))
      throw new IntegrationRefusal(
        // i18n-exempt: a refusal the first mate reads, which stays English
        row.binding.kind === "inbox"
          ? `${this.options.rowName(row)} takes no Use on: its rule belongs to no project, so a limit would stop it.`
          : `${this.options.rowName(row)} is where projects live, so every project on it keeps reaching it; it takes no Use on.`,
      );
    const held = this.held();
    const all: Record<string, SavedUseOn> =
      this.options.store.readUseOn() ??
      Object.fromEntries(
        this.options
          .rows()
          .filter((other) => integrationTakesUseOn(other.binding.kind))
          .map((other) => [
            other.connection.id,
            held.has(other.connection.id) ? ("unchosen" as const) : ("unread" as const),
          ]),
      );
    const saved = savedUseOn(projects);
    if (saved) all[row.connection.id] = saved;
    else delete all[row.connection.id];
    const id = row.connection.id;
    if (saved || !held.has(id)) {
      // A list in the record wins over a note that stays behind, so the note's removal decides nothing.
      this.options.store.writeUseOn(all);
      this.unwritten.delete(id);
      this.releaseHeld(held, (other) => other === id || all[other] === "unchosen");
      return;
    }
    // All projects is an absent entry, which a note would read as no choice: lift the note first, so a
    // completed save leaves no note beside it. The note's removal failing stops the save before the entry is
    // written. An interruption between the two writes is not covered: the note is gone, and a readable record that omits the row, or an entry saved earlier, decides its reach.
    const rest = [...held].filter((other) => other !== id);
    this.options.store.writeUseOnHeld(rest);
    try {
      this.options.store.writeUseOn(all);
    } catch (error) {
      try {
        this.options.store.writeUseOnHeld([...held]);
      } catch {
        // The entry's write and the note's restore both failed: the save throws and only memory refuses the row, until a restart.
        this.unwritten.add(id);
      }
      throw error;
    }
    this.unwritten.delete(id);
  }

  /** Drops the held rows the saved record now answers for. A note that stays behind a list or an unchosen entry changes nothing, since the entry wins. */
  private releaseHeld(held: Set<string>, answered: (id: string) => boolean): void {
    const rest = [...held].filter((id) => !answered(id));
    if (rest.length === held.size) return;
    try {
      this.options.store.writeUseOnHeld(rest);
    } catch {
      // Left as it was: a note beside a list or an unchosen entry changes nothing the record says.
    }
  }

  /** A removed connection's Use on goes with it; a connection added later under its id is a new one, unchosen when an add door brings it. */
  forget(id: string): void {
    this.unwritten.delete(id);
    this.releaseHeld(this.held(), (held) => held === id);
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
