import { randomUUID } from "node:crypto";
import {
  DELEGATED_DECISIONS_MAX,
  DELEGATED_ENTRIES_MAX,
  type DelegatedChoice,
  type DelegatedDecision,
  type DelegatedEntry,
  type DelegatedEntryRequest,
  type DelegatedEntryView,
  type DelegatedReadsFile,
  type DelegatedReadsView,
  delegatedChoiceSchema,
  delegatedEntrySchema,
} from "@shared/delegatedReads";
import * as m from "@shared/i18n/messages.generated";
import { throughNow } from "../askedFromTheCommand";
import type { IntegrationActionSpec } from "./binding";
import { actionRefusal, DelegatedRefusal, inputFields, resourceFor } from "./delegatedEligibility";
import type { IntegrationSettingsStore } from "./store";

/**
 * The owner's delegated read policy (docs/integrations.md, "Delegated
 * reads"): `IntegrationsService` builds the one instance and is the only
 * thing that calls its writers. The switch is off until the person turns it
 * on in a window, and an unreadable file reads as off. Every change of the
 * switch or an entry makes the mark again, which whatever waits on the
 * policy compares.
 */

/** A connection as the policy sees it: its reference, its names and its actions. */
export type PolicyRow = {
  ref: string;
  id: string;
  name: string;
  actions: readonly IntegrationActionSpec[];
};

/** What the service tells the policy of the app around it. */
export type PolicyWorld = {
  rows: () => readonly PolicyRow[];
  /** The ids of the projects the person has. */
  projects: () => readonly string[];
  /** An action's revision (`actionRevision`), which the form shows and an entry binds. */
  revision: (spec: IntegrationActionSpec) => string;
  /** An action's revision and rule mark now, which an entry binds. */
  bound: (row: PolicyRow, spec: IntegrationActionSpec) => { signature: string; mark: string };
};

export class DelegatedReadPolicy {
  constructor(
    private readonly store: IntegrationSettingsStore,
    private readonly world: PolicyWorld,
    private readonly now: () => number,
  ) {}

  /** The policy as saved; off with no entries when the file is missing or unreadable. */
  state(): { file: DelegatedReadsFile; readable: boolean } {
    return this.store.readDelegatedReads();
  }

  /**
   * Turning on and editing entries answer the person's own window and
   * nothing else: the command and a call's voice mark their work
   * (`throughNow`), so neither can reach these writers however they were
   * routed.
   */
  private windowOnly(): void {
    if (throughNow() !== undefined) throw new DelegatedRefusal(m.integrationsDelegatedWindowOnly());
  }

  /** Write whole with a new mark, keeping the decisions. */
  private write(change: (file: DelegatedReadsFile) => DelegatedReadsFile): void {
    const { file } = this.state();
    this.store.writeDelegatedReads({ ...change(this.ended(file)), version: 1, mark: randomUUID() });
  }

  /**
   * An entry whose action is present and now differs in revision or rule mark
   * ends for good on the next write: its revision is emptied, which no action
   * has, so a connector restoring the old revision cannot bring it back.
   * An action that is absent, as when a server is offline, or whose words cannot be read keeps its entry.
   */
  private ended(file: DelegatedReadsFile): DelegatedReadsFile {
    const rows = this.world.rows();
    const memo = new Map<string, { signature: string; mark: string } | undefined>();
    return {
      ...file,
      entries: file.entries.map((entry) => {
        if (entry.signature === "") return entry;
        const { now, live } = this.bindingOf(entry, rows, memo);
        return now && !live ? { ...entry, signature: "" } : entry;
      }),
    };
  }

  turnOn(): void {
    this.windowOnly();
    this.write((file) => ({ ...file, on: true }));
  }

  /** Off from any window, the command, command search or the first mate; answers whether it moved. */
  turnOff(): boolean {
    const { file, readable } = this.state();
    if (!file.on && readable) return false;
    this.write((current) => ({ ...current, on: false }));
    return true;
  }

  add(request: DelegatedEntryRequest): DelegatedEntry {
    this.windowOnly();
    const { file } = this.state();
    if (file.entries.length >= DELEGATED_ENTRIES_MAX)
      throw new DelegatedRefusal(
        m.integrationsDelegatedFull({ count: String(DELEGATED_ENTRIES_MAX) }),
      );
    if (!this.world.projects().includes(request.project))
      throw new DelegatedRefusal(m.integrationsDelegatedNoProject());
    const rows = this.world.rows();
    const row = rows.find((one) => one.ref === request.connection);
    if (!row) throw new DelegatedRefusal(m.integrationsDelegatedNoConnection());
    const spec = row.actions.find((one) => one.name === request.action);
    if (!spec)
      throw new DelegatedRefusal(
        m.integrationsDelegatedNoAction({ name: row.name, action: request.action }),
      );
    let entry: DelegatedEntry;
    try {
      if (request.revision !== this.world.revision(spec))
        throw new DelegatedRefusal(m.integrationsDelegatedChanged({ action: spec.label }));
      const { resource, ownerSays } = resourceFor(spec, request);
      entry = {
        id: randomUUID(),
        project: request.project,
        connection: row.ref,
        action: spec.name,
        ...this.world.bound(row, spec),
        resource,
        ...(ownerSays ? { ownerSays } : {}),
        at: this.now(),
      };
      // An entry the saved file's shape refuses, as one naming an input the wire cannot carry, is refused here, not at the write.
      if (!delegatedEntrySchema.safeParse(entry).success)
        throw new DelegatedRefusal(m.integrationsDelegatedInputsUnread({ action: spec.label }));
    } catch (caught) {
      // One action's metadata the policy cannot read refuses that entry alone.
      if (caught instanceof DelegatedRefusal) throw caught;
      throw new DelegatedRefusal(m.integrationsDelegatedInputsUnread({ action: spec.label }));
    }
    const memo = new Map<string, { signature: string; mark: string } | undefined>();
    // An ended entry stays in the list as history and does not stop the same read being added again.
    const same = JSON.stringify([entry.project, entry.connection, entry.action, entry.resource]);
    if (
      file.entries.some(
        (kept) =>
          JSON.stringify([kept.project, kept.connection, kept.action, kept.resource]) === same &&
          this.bindingOf(kept, rows, memo).live,
      )
    )
      throw new DelegatedRefusal(m.integrationsDelegatedDuplicate());
    this.write((current) => ({ ...current, entries: [...current.entries, entry] }));
    return entry;
  }

  remove(id: string): void {
    this.windowOnly();
    if (!this.state().file.entries.some((entry) => entry.id === id))
      throw new DelegatedRefusal(m.integrationsDelegatedNoEntry());
    this.write((current) => ({
      ...current,
      entries: current.entries.filter((entry) => entry.id !== id),
    }));
  }

  /** A decision the first mate made inside the policy, kept for Settings' recent list; the mark stays. */
  record(decision: DelegatedDecision): void {
    const { file } = this.state();
    this.store.writeDelegatedReads({
      ...file,
      mark: file.mark || randomUUID(),
      decisions: [decision, ...file.decisions].slice(0, DELEGATED_DECISIONS_MAX),
    });
  }

  /**
   * An entry's connection and action now, and whether the entry still holds
   * under them. An action whose metadata cannot be read ends its entries.
   */
  private bindingOf(
    entry: DelegatedEntry,
    rows: readonly PolicyRow[],
    memo = new Map<string, { signature: string; mark: string } | undefined>(),
  ): {
    row?: PolicyRow;
    spec?: IntegrationActionSpec;
    /** What the action binds now; absent when it cannot be read. */
    now?: { signature: string; mark: string };
    live: boolean;
  } {
    const row = rows.find((one) => one.ref === entry.connection);
    const spec = row?.actions.find((one) => one.name === entry.action);
    if (!row || !spec) return { live: false };
    const key = `${row.ref}\u0000${spec.name}`;
    if (!memo.has(key)) {
      try {
        memo.set(key, this.world.bound(row, spec));
      } catch {
        memo.set(key, undefined);
      }
    }
    const now = memo.get(key);
    return {
      row,
      spec,
      now,
      live: now !== undefined && now.signature === entry.signature && now.mark === entry.mark,
    };
  }

  /**
   * The form's choice for one action. An action whose metadata the wire shape
   * cannot carry, or that throws while it is read, shows as refused alone;
   * one that cannot even be named is left out, so no action takes the whole
   * view down with it.
   */
  private choiceOf(row: PolicyRow, spec: IntegrationActionSpec): DelegatedChoice | undefined {
    const named = {
      connection: row.ref,
      integration: row.id,
      name: row.name.slice(0, 256),
      action: spec.name,
      label: spec.label.slice(0, 64),
    };
    try {
      const refusal = actionRefusal(spec, { takesStatement: false, returnsKey: false });
      const fields = inputFields(spec);
      const parsed = delegatedChoiceSchema.safeParse({
        ...named,
        revision: this.world.revision(spec),
        fields: (fields ?? []).map(({ name, text, required, value }) => ({
          name,
          text,
          required,
          value,
        })),
        place: spec.scope !== undefined,
        asksOwner: spec.yields === undefined && spec.mcpTool !== undefined,
        ...(refusal ? { refusal } : {}),
      });
      if (parsed.success) return parsed.data;
    } catch {
      // Falls through to the refused choice below.
    }
    const bare = delegatedChoiceSchema.safeParse({
      ...named,
      revision: "",
      fields: [],
      place: false,
      asksOwner: false,
      refusal: m.integrationsDelegatedInputsUnread({ action: named.label }).slice(0, 1024),
    });
    return bare.success ? bare.data : undefined;
  }

  /** The policy as Settings draws it, with what the form may name. */
  view(): DelegatedReadsView {
    const { file, readable } = this.state();
    const rows = this.world.rows();
    const memo = new Map<string, { signature: string; mark: string } | undefined>();
    const entries = file.entries.map((entry): DelegatedEntryView => {
      const { row, spec, live } = this.bindingOf(entry, rows, memo);
      return {
        id: entry.id,
        project: entry.project,
        connection: entry.connection,
        ...(row ? { name: row.name.slice(0, 256) } : {}),
        action: entry.action,
        ...(spec ? { label: spec.label.slice(0, 64) } : {}),
        resource: entry.resource,
        live,
        at: entry.at,
      };
    });
    const choices = rows.flatMap((row) =>
      row.actions.flatMap((spec) => this.choiceOf(row, spec) ?? []),
    );
    return {
      on: file.on,
      readable,
      mark: file.mark,
      entries,
      decisions: file.decisions,
      choices: choices.slice(0, 4096),
    };
  }
}
