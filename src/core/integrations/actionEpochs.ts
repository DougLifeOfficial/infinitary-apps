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
 * is not on record has no mark to bind (`markOf`).
 */
export class ActionEpochs {
  private readonly revisions = new WeakMap<IntegrationActionSpec, string>();
  private kept: Records | undefined;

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

  /** The record, read once and then kept; a file that cannot be read is read again next time. */
  private records(): Records | undefined {
    if (!this.kept) this.kept = this.store.actionEpochs();
    return this.kept;
  }

  /**
   * The mark an entry binds for the action as it now reads: its rule mark and
   * its epoch in one value, within the saved entry's limit. Undefined when
   * the epoch for this revision is not on record, so nothing unverified binds.
   */
  markOf(ref: string, spec: IntegrationActionSpec): string | undefined {
    const kept = this.records()?.[ref]?.[spec.name];
    if (!kept || kept.revision !== this.revisionOf(spec)) return undefined;
    return createHash("sha256")
      .update(JSON.stringify([this.yeses.ruleMark(ref, spec), kept.epoch]))
      .digest("hex")
      .slice(0, 48);
  }

  /**
   * Notes the actions of every present connection. A failed write is
   * contained here: the unrecorded change leaves its action without a mark
   * until a later read records it, and every other integration read goes on.
   */
  settle(rows: readonly EpochRow[]): void {
    try {
      const before = this.records();
      if (!before) return;
      const next: Records = {};
      for (const row of rows)
        for (const spec of row.actions) {
          const revision = this.revisionOf(spec);
          const record = before[row.ref]?.[spec.name];
          (next[row.ref] ??= {})[spec.name] =
            record?.revision === revision ? record : { revision, epoch: randomUUID() };
        }
      const absent = Object.entries(before).flatMap(([ref, actions]) =>
        Object.keys(actions)
          .filter((name) => !next[ref]?.[name])
          .map((name) => [ref, name] as const),
      );
      if (absent.length) {
        const { file, readable } = this.store.readDelegatedReads();
        const named = new Set(
          file.entries.map((entry) => `${entry.connection}\u0000${entry.action}`),
        );
        for (const [ref, name] of absent)
          if (!readable || named.has(`${ref}\u0000${name}`))
            (next[ref] ??= {})[name] = before[ref]?.[name] as { revision: string; epoch: string };
      }
      if (isDeepStrictEqual(next, before)) return;
      this.store.writeActionEpochs(next);
      this.kept = next;
    } catch {
      this.kept = undefined;
    }
  }
}
