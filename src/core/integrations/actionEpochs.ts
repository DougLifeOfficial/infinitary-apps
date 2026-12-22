import { randomUUID } from "node:crypto";
import type { IntegrationActionSpec } from "./binding";
import { actionRevision } from "./delegatedEligibility";
import type { IntegrationSettingsStore } from "./store";

/** What one connection offers now, as the owner's read of its connections gives it. */
type EpochRow = { ref: string; actions: readonly IntegrationActionSpec[] };

/**
 * The action owner's memory of when an action's revision last changed. An
 * action takes a fresh epoch each time a read of the connections finds it
 * with another revision, so an entry bound to an epoch stays ended when a
 * connector later restores the old words: hashes come back, epochs do not.
 * Only a read that finds an action present writes: a connection signed out,
 * or an action it does not list for now, keeps its record, and a file that
 * cannot be read is never written over.
 */
export class ActionEpochs {
  private readonly revisions = new WeakMap<IntegrationActionSpec, string>();

  constructor(private readonly store: IntegrationSettingsStore) {}

  private revisionOf(spec: IntegrationActionSpec): string {
    let revision = this.revisions.get(spec);
    if (revision === undefined) {
      revision = actionRevision(spec);
      this.revisions.set(spec, revision);
    }
    return revision;
  }

  /** The epoch the action's current revision began in; empty before any read has seen it. */
  epochOf(ref: string, spec: IntegrationActionSpec): string {
    const kept = this.store.actionEpochs()?.[ref]?.[spec.name];
    return kept && kept.revision === this.revisionOf(spec) ? kept.epoch : "";
  }

  /** Notes every present connection's actions; a connection missing from this read keeps its record. */
  settle(rows: readonly EpochRow[]): void {
    const all = this.store.actionEpochs();
    if (!all) return;
    let changed = false;
    for (const row of rows) {
      const kept = all[row.ref] ?? {};
      const next = { ...kept };
      for (const spec of row.actions) {
        const revision = this.revisionOf(spec);
        if (kept[spec.name]?.revision === revision) continue;
        next[spec.name] = { revision, epoch: randomUUID() };
        changed = true;
      }
      if (Object.keys(next).length) all[row.ref] = next;
    }
    if (changed) this.store.writeActionEpochs(all);
  }
}
