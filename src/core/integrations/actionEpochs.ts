import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { IntegrationYeses } from "../yeses/integrationYeses";
import type { IntegrationActionSpec } from "./binding";
import { actionRevision } from "./delegatedEligibility";
import type { IntegrationSettingsStore } from "./store";

/** What one connection offers now, as the owner's read of its connections gives it. */
type EpochRow = { ref: string; actions: readonly IntegrationActionSpec[] };
type Records = Record<string, Record<string, { revision: string; epoch: string }>>;

/**
 * The action owner's memory of when an action's revision last changed. An
 * action takes a fresh epoch each time a read of the connections finds it
 * with another revision, so an entry bound to an epoch stays ended when a
 * connector later restores the old words: hashes come back, epochs do not.
 * Only the action owner writes the record. An action absent from a read keeps
 * its record while a saved entry names it and is forgotten otherwise, so the
 * file stays within the connections' actions and the policy's entries; a
 * file that cannot be read is never written over, and an action whose epoch
 * is not on record has no mark to bind (`markOf`). A run never trusts the
 * epochs an earlier run saved, because a change that run saw but could not
 * save leaves no trace (the captain's choice on INA-8's review: require
 * fresh entries after a restart): its first read that can write gives every
 * present action a fresh epoch and forgets the rest, so entries saved before
 * the start read as ended and are added again. A record this run cannot read
 * is treated the same once it can.
 */
export class ActionEpochs {
  private readonly revisions = new WeakMap<IntegrationActionSpec, string>();
  private kept: Records | undefined;
  /** The record could not be read in this connection read; the next read tries again. */
  private unavailable = false;
  /** The record in memory is newer than the file: a write failed, so nothing binds until one lands. */
  private pending = false;
  /** No epoch saved by an earlier run, or before the record was unreadable, is trusted until a write of fresh ones lands. */
  private unproved = true;

  constructor(
    private readonly store: IntegrationSettingsStore,
    private readonly yeses: Pick<IntegrationYeses, "ruleMark">,
  ) {}

  private revisionOf(spec: IntegrationActionSpec): string {
    let revision = this.revisions.get(spec);
    if (revision === undefined) {
      revision = actionRevision(spec);
      this.revisions.set(spec, revision);
    }
    return revision;
  }

  /** The record, read once and then kept; one that cannot be read stays unavailable for the rest of the connection read. */
  private records(): Records | undefined {
    if (!this.kept && !this.unavailable) {
      this.kept = this.store.actionEpochs();
      this.unavailable = !this.kept;
    }
    return this.kept;
  }

  /**
   * The mark an entry binds for the action as it now reads: its rule mark and
   * its epoch in one value, within the saved entry's limit. Undefined when
   * the epoch for this revision is not safely on record, so nothing
   * unverified binds.
   */
  markOf(ref: string, spec: IntegrationActionSpec): string | undefined {
    const kept = this.records()?.[ref]?.[spec.name];
    if (this.pending || this.unproved) return undefined;
    if (!kept || kept.revision !== this.revisionOf(spec)) return undefined;
    return createHash("sha256")
      .update(JSON.stringify([this.yeses.ruleMark(ref, spec), kept.epoch]))
      .digest("hex")
      .slice(0, 48);
  }

  /**
   * Notes the actions of every present connection. A failed write is
   * contained here: the change stays in memory, so restoring the old words
   * cannot reuse the old epoch, and nothing binds until a later read writes
   * it; every other integration read goes on.
   */
  settle(rows: readonly EpochRow[]): void {
    this.unavailable = false;
    const before = this.records();
    if (!before) return;
    const next: Records = {};
    let changed = false;
    for (const row of rows) {
      const actions: Records[string] = {};
      for (const spec of row.actions) {
        const revision = this.revisionOf(spec);
        const record = before[row.ref]?.[spec.name];
        const same = record?.revision === revision;
        if (record && !same) changed = true;
        actions[spec.name] =
          !this.unproved && same && record ? record : { revision, epoch: randomUUID() };
      }
      next[row.ref] = actions;
    }
    const absent = Object.entries(before).flatMap(([ref, actions]) =>
      Object.keys(actions)
        .filter((name) => !next[ref]?.[name])
        .map((name) => [ref, name] as const),
    );
    if (absent.length && !this.unproved) {
      const { file, readable } = this.store.readDelegatedReads();
      const named = new Set(
        file.entries.map((entry) => `${entry.connection}\u0000${entry.action}`),
      );
      for (const [ref, name] of absent)
        if (!readable || named.has(`${ref}\u0000${name}`))
          next[ref] = { ...next[ref], [name]: before[ref]?.[name] as Records[string][string] };
    }
    if (!isDeepStrictEqual(next, before) || this.pending || this.unproved) {
      const held = this.pending;
      try {
        this.store.writeActionEpochs(next);
        this.kept = next;
        this.pending = false;
        this.unproved = false;
      } catch {
        // Only a changed action needs holding: its change stays in memory and `pending` holds binding back until a write lands. A write that only adds or prunes loses nothing.
        if (changed || held) {
          this.pending = true;
          this.kept = next;
        }
        return;
      }
    }
  }
}
