import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delegatedEntrySchema } from "@shared/delegatedReads";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTIONS,
  GITHUB_READ,
  PROJECT,
  revisionOf,
} from "../../../tests/helpers/delegatedReadsWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ActionEpochs } from "./actionEpochs";
import type { IntegrationActionSpec } from "./binding";
import { actionRevision } from "./delegatedEligibility";
import { DelegatedReadPolicy, type PolicyWorld } from "./delegatedReads";
import { IntegrationSettingsStore } from "./store";

/**
 * An entry the owner ended stays ended (the captain's choice on INA-8's
 * review: "Keep ended entries ended now"): a connector that changes an
 * action's words and then restores them brings the same hash back, so only
 * the owner's own record of the change can keep the entry from returning.
 */

const GITHUB = CONNECTIONS[0]?.ref ?? "";
const CHANGED: IntegrationActionSpec = { ...GITHUB_READ, destructive: true };
const FILE = "delegated-reads.json";
/** A rule mark as `writeRules` makes one. */
const RULE = randomUUID();

const rowOf = (spec: IntegrationActionSpec, ref = GITHUB) => [{ ref, actions: [spec] }];

function epochsIn(root: string) {
  const store = new IntegrationSettingsStore(root);
  return { store, epochs: new ActionEpochs(store, { ruleMark: () => RULE }) };
}

function worldOf(epochs: ActionEpochs, offered: () => IntegrationActionSpec): PolicyWorld {
  return {
    rows: () => [{ ...(CONNECTIONS[0] as (typeof CONNECTIONS)[number]), actions: [offered()] }],
    projects: () => [PROJECT],
    revision: actionRevision,
    bound: (row, spec) => {
      const mark = epochs.markOf(row.ref, spec);
      return mark === undefined ? undefined : { signature: actionRevision(spec), mark };
    },
  };
}

describe("an action's mark", () => {
  it("changes when the action's words change and is not reused when they are restored", () => {
    const { epochs } = epochsIn(scratchDir("action-epochs-"));
    epochs.settle(rowOf(GITHUB_READ));
    const first = epochs.markOf(GITHUB, GITHUB_READ);
    expect(first).toBeDefined();
    epochs.settle(rowOf(GITHUB_READ));
    expect(epochs.markOf(GITHUB, GITHUB_READ)).toBe(first);
    epochs.settle(rowOf(CHANGED));
    const second = epochs.markOf(GITHUB, CHANGED);
    expect(second).not.toBe(first);
    epochs.settle(rowOf(GITHUB_READ));
    expect([first, second]).not.toContain(epochs.markOf(GITHUB, GITHUB_READ));
  });

  it("fits a saved entry beside a real rule mark", () => {
    const { epochs } = epochsIn(scratchDir("action-epochs-"));
    epochs.settle(rowOf(GITHUB_READ));
    const mark = epochs.markOf(GITHUB, GITHUB_READ);
    expect(mark).toMatch(/^[0-9a-f]{48}$/);
    expect(
      delegatedEntrySchema.safeParse({
        id: randomUUID(),
        project: PROJECT,
        connection: GITHUB,
        action: GITHUB_READ.name,
        signature: actionRevision(GITHUB_READ),
        mark,
        resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
        at: 1,
      }).success,
    ).toBe(true);
  });

  it("has none before the action is on record, and none while the record cannot be read", () => {
    const root = scratchDir("action-epochs-");
    const { epochs } = epochsIn(root);
    expect(epochs.markOf(GITHUB, GITHUB_READ)).toBeUndefined();
    const { epochs: restarted } = epochsIn(root);
    writeFileSync(join(root, "action-epochs.json"), "not json");
    restarted.settle(rowOf(GITHUB_READ));
    expect(restarted.markOf(GITHUB, GITHUB_READ)).toBeUndefined();
    expect(readFileSync(join(root, "action-epochs.json"), "utf8")).toBe("not json");
  });

  it("stays absent when the record cannot be written, without throwing", () => {
    const { store, epochs } = epochsIn(scratchDir("action-epochs-"));
    const write = vi.spyOn(store, "writeActionEpochs").mockImplementation(() => {
      throw new Error("disk full");
    });
    expect(() => epochs.settle(rowOf(GITHUB_READ))).not.toThrow();
    expect(epochs.markOf(GITHUB, GITHUB_READ)).toBeUndefined();
    write.mockRestore();
    epochs.settle(rowOf(GITHUB_READ));
    expect(epochs.markOf(GITHUB, GITHUB_READ)).toBeDefined();
    // A change whose record failed to save binds nothing, though an older record of the action is on file.
    vi.spyOn(store, "writeActionEpochs").mockImplementation(() => {
      throw new Error("disk full");
    });
    epochs.settle(rowOf(CHANGED));
    expect(epochs.markOf(GITHUB, CHANGED)).toBeUndefined();
  });

  it("does not let a restored action reuse its old epoch after a failed write", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    const policy = new DelegatedReadPolicy(
      store,
      worldOf(epochs, () => GITHUB_READ),
      () => 1,
    );
    epochs.settle(rowOf(GITHUB_READ));
    policy.add({
      project: PROJECT,
      connection: GITHUB,
      action: GITHUB_READ.name,
      revision: revisionOf(GITHUB, GITHUB_READ.name),
      resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
    });
    const first = epochs.markOf(GITHUB, GITHUB_READ);
    const write = vi.spyOn(store, "writeActionEpochs").mockImplementation(() => {
      throw new Error("disk full");
    });
    epochs.settle(rowOf(CHANGED));
    epochs.settle(rowOf(GITHUB_READ));
    expect(epochs.markOf(GITHUB, GITHUB_READ)).toBeUndefined();
    write.mockRestore();
    epochs.settle(rowOf(GITHUB_READ));
    const restored = epochs.markOf(GITHUB, GITHUB_READ);
    expect(restored).toBeDefined();
    expect(restored).not.toBe(first);
    expect(policy.view().entries[0]?.live).toBe(false);
  });

  // The captain's choice on INA-8's review: an ended entry stays ended, even when the change was seen but could not be saved.
  it("keeps an entry ended when the app restarts after a change it could not save and the old words return", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    epochs.settle(rowOf(GITHUB_READ));
    const policyOf = (world: ActionEpochs) =>
      new DelegatedReadPolicy(
        store,
        worldOf(world, () => GITHUB_READ),
        () => 1,
      );
    policyOf(epochs).add({
      project: PROJECT,
      connection: GITHUB,
      action: GITHUB_READ.name,
      revision: revisionOf(GITHUB, GITHUB_READ.name),
      resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
    });
    vi.spyOn(store, "writeActionEpochs").mockImplementation(() => {
      throw new Error("disk full");
    });
    epochs.settle(rowOf(CHANGED));
    vi.restoreAllMocks();
    const restarted = epochsIn(root);
    restarted.epochs.settle(rowOf(GITHUB_READ));
    expect(policyOf(restarted.epochs).view().entries[0]?.live).toBe(false);
    restarted.epochs.settle(rowOf(GITHUB_READ));
    expect(restarted.epochs.markOf(GITHUB, GITHUB_READ)).toBeDefined();
  });

  it("keeps an entry ended when a change was seen while the record could not be read and the old words return", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    epochs.settle(rowOf(GITHUB_READ));
    const policy = new DelegatedReadPolicy(
      store,
      worldOf(epochs, () => GITHUB_READ),
      () => 1,
    );
    policy.add({
      project: PROJECT,
      connection: GITHUB,
      action: GITHUB_READ.name,
      revision: revisionOf(GITHUB, GITHUB_READ.name),
      resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
    });
    const saved = readFileSync(join(root, "action-epochs.json"), "utf8");
    const { epochs: blind } = epochsIn(root);
    writeFileSync(join(root, "action-epochs.json"), "not json");
    blind.settle(rowOf(CHANGED));
    expect(blind.markOf(GITHUB, CHANGED)).toBeUndefined();
    writeFileSync(join(root, "action-epochs.json"), saved);
    const { store: later, epochs: after } = epochsIn(root);
    after.settle(rowOf(GITHUB_READ));
    expect(
      new DelegatedReadPolicy(
        later,
        worldOf(after, () => GITHUB_READ),
        () => 1,
      ).view().entries[0]?.live,
    ).toBe(false);
  });

  // The captain's choice on INA-8's review ("Require fresh entries"): a restart never trusts an earlier run's epochs.
  it("ends every entry saved by an earlier run on a restart, and an entry added after it is live", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    epochs.settle(rowOf(GITHUB_READ));
    const entry = {
      project: PROJECT,
      connection: GITHUB,
      action: GITHUB_READ.name,
      revision: revisionOf(GITHUB, GITHUB_READ.name),
      resource: { kind: "fields" as const, fields: { path: ["/repos/acme/api"] } },
    };
    const policyOf = (world: ActionEpochs, saved: IntegrationSettingsStore) =>
      new DelegatedReadPolicy(
        saved,
        worldOf(world, () => GITHUB_READ),
        () => 1,
      );
    policyOf(epochs, store).add(entry);
    expect(policyOf(epochs, store).view().entries[0]?.live).toBe(true);
    const restarted = epochsIn(root);
    expect(restarted.epochs.markOf(GITHUB, GITHUB_READ)).toBeUndefined();
    restarted.epochs.settle(rowOf(GITHUB_READ));
    const after = policyOf(restarted.epochs, restarted.store);
    expect(after.view().entries.map((one) => one.live)).toEqual([false]);
    after.add({ ...entry, resource: { kind: "fields", fields: { path: ["/repos/acme/web"] } } });
    expect(after.view().entries.map((one) => one.live)).toEqual([false, true]);
  });

  it("keeps every entry live within a run when only pruning an unrelated action failed", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    const OTHER = "other-connection";
    epochs.settle([...rowOf(GITHUB_READ), ...rowOf(GITHUB_READ, OTHER)]);
    const policy = new DelegatedReadPolicy(
      store,
      worldOf(epochs, () => GITHUB_READ),
      () => 1,
    );
    policy.add({
      project: PROJECT,
      connection: GITHUB,
      action: GITHUB_READ.name,
      revision: revisionOf(GITHUB, GITHUB_READ.name),
      resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
    });
    const mark = epochs.markOf(GITHUB, GITHUB_READ);
    vi.spyOn(store, "writeActionEpochs").mockImplementation(() => {
      throw new Error("disk full");
    });
    epochs.settle(rowOf(GITHUB_READ));
    vi.restoreAllMocks();
    expect(epochs.markOf(GITHUB, GITHUB_READ)).toBe(mark);
    expect(policy.view().entries[0]?.live).toBe(true);
  });

  it("reads an unreadable record once per connection read, then again on the next", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    writeFileSync(join(root, "action-epochs.json"), "not json");
    const read = vi.spyOn(store, "actionEpochs");
    epochs.settle(rowOf(GITHUB_READ));
    for (let n = 0; n < 50; n += 1) epochs.markOf(GITHUB, GITHUB_READ);
    expect(read).toHaveBeenCalledTimes(1);
    epochs.settle(rowOf(GITHUB_READ));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads the record once however many actions are asked", () => {
    const { store, epochs } = epochsIn(scratchDir("action-epochs-"));
    epochs.settle(rowOf(GITHUB_READ));
    const read = vi.spyOn(store, "actionEpochs");
    for (let n = 0; n < 50; n += 1) epochs.markOf(GITHUB, GITHUB_READ);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("what the record keeps", () => {
  it("forgets a connection that is gone unless a saved entry names it", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    const gone = "c-retired";
    epochs.settle([...rowOf(GITHUB_READ), ...rowOf(GITHUB_READ, gone)]);
    expect(Object.keys(store.actionEpochs() ?? {}).sort()).toEqual([GITHUB, gone].sort());
    epochs.settle(rowOf(GITHUB_READ));
    expect(Object.keys(store.actionEpochs() ?? {})).toEqual([GITHUB]);
  });

  it("keeps the record of an action a saved entry names while the connection is away", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    const policy = new DelegatedReadPolicy(
      store,
      worldOf(epochs, () => GITHUB_READ),
      () => 1,
    );
    epochs.settle(rowOf(GITHUB_READ));
    policy.add({
      project: PROJECT,
      connection: GITHUB,
      action: GITHUB_READ.name,
      revision: revisionOf(GITHUB, GITHUB_READ.name),
      resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
    });
    const first = epochs.markOf(GITHUB, GITHUB_READ);
    epochs.settle([]);
    epochs.settle(rowOf(GITHUB_READ));
    expect(epochs.markOf(GITHUB, GITHUB_READ)).toBe(first);
    expect(policy.view().entries[0]?.live).toBe(true);
  });

  it("keeps every record when the policy cannot be read", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    epochs.settle(rowOf(GITHUB_READ));
    mkdirSync(join(root, FILE));
    epochs.settle([]);
    expect(Object.keys(store.actionEpochs() ?? {})).toEqual([GITHUB]);
  });
});

describe("an entry whose action changed and was restored", () => {
  it("stays ended without any write to the policy, and a real rule mark still binds", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    let offered: IntegrationActionSpec = GITHUB_READ;
    const policy = new DelegatedReadPolicy(
      store,
      worldOf(epochs, () => offered),
      () => 1,
    );
    epochs.settle(rowOf(offered));
    policy.add({
      project: PROJECT,
      connection: GITHUB,
      action: GITHUB_READ.name,
      revision: revisionOf(GITHUB, GITHUB_READ.name),
      resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
    });
    expect(policy.view().entries[0]?.live).toBe(true);
    const written = readFileSync(join(root, FILE), "utf8");
    offered = CHANGED;
    epochs.settle(rowOf(offered));
    expect(policy.view().entries[0]?.live).toBe(false);
    offered = GITHUB_READ;
    epochs.settle(rowOf(offered));
    expect(policy.view().entries[0]?.live).toBe(false);
    expect(readFileSync(join(root, FILE), "utf8")).toBe(written);
  });

  it("refuses a new entry while the action's epoch is not on record", () => {
    const root = scratchDir("action-epochs-");
    const { store, epochs } = epochsIn(root);
    const policy = new DelegatedReadPolicy(
      store,
      worldOf(epochs, () => GITHUB_READ),
      () => 1,
    );
    expect(() =>
      policy.add({
        project: PROJECT,
        connection: GITHUB,
        action: GITHUB_READ.name,
        revision: revisionOf(GITHUB, GITHUB_READ.name),
        resource: { kind: "fields", fields: { path: ["/repos/acme/api"] } },
      }),
    ).toThrow("changed after this form showed it");
    expect(policy.view().entries).toEqual([]);
  });
});
