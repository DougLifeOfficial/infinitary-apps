import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

function world(epochs: ActionEpochs, offered: () => IntegrationActionSpec): PolicyWorld {
  return {
    rows: () => [{ ...(CONNECTIONS[0] as (typeof CONNECTIONS)[number]), actions: [offered()] }],
    projects: () => [PROJECT],
    revision: actionRevision,
    bound: (row, spec) => ({
      signature: actionRevision(spec),
      mark: epochs.epochOf(row.ref, spec),
    }),
  };
}

describe("an action's epoch", () => {
  it("changes when the action's words change and is not reused when they are restored", () => {
    const store = new IntegrationSettingsStore(scratchDir("action-epochs-"));
    const epochs = new ActionEpochs(store);
    const row = (spec: IntegrationActionSpec) => [{ ref: GITHUB, actions: [spec] }];
    epochs.settle(row(GITHUB_READ));
    const first = epochs.epochOf(GITHUB, GITHUB_READ);
    expect(first).not.toBe("");
    epochs.settle(row(GITHUB_READ));
    expect(epochs.epochOf(GITHUB, GITHUB_READ)).toBe(first);
    epochs.settle(row(CHANGED));
    const second = epochs.epochOf(GITHUB, CHANGED);
    expect(second).not.toBe(first);
    epochs.settle(row(GITHUB_READ));
    const third = epochs.epochOf(GITHUB, GITHUB_READ);
    expect([first, second]).not.toContain(third);
  });

  it("keeps its record while the connection is missing and writes nothing over an unreadable file", () => {
    const root = scratchDir("action-epochs-");
    const store = new IntegrationSettingsStore(root);
    const epochs = new ActionEpochs(store);
    epochs.settle([{ ref: GITHUB, actions: [GITHUB_READ] }]);
    const first = epochs.epochOf(GITHUB, GITHUB_READ);
    epochs.settle([]);
    epochs.settle([{ ref: GITHUB, actions: [] }]);
    expect(epochs.epochOf(GITHUB, GITHUB_READ)).toBe(first);
    const file = join(root, "action-epochs.json");
    writeFileSync(file, "not json");
    epochs.settle([{ ref: GITHUB, actions: [CHANGED] }]);
    expect(readFileSync(file, "utf8")).toBe("not json");
    chmodSync(file, 0o600);
  });
});

describe("an entry whose action changed and was restored", () => {
  it("stays ended without any write to the policy", () => {
    const root = scratchDir("action-epochs-");
    const store = new IntegrationSettingsStore(root);
    const epochs = new ActionEpochs(store);
    let offered: IntegrationActionSpec = GITHUB_READ;
    const policy = new DelegatedReadPolicy(
      store,
      world(epochs, () => offered),
      () => 1,
    );
    epochs.settle([{ ref: GITHUB, actions: [offered] }]);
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
    epochs.settle([{ ref: GITHUB, actions: [offered] }]);
    expect(policy.view().entries[0]?.live).toBe(false);
    offered = GITHUB_READ;
    epochs.settle([{ ref: GITHUB, actions: [offered] }]);
    expect(policy.view().entries[0]?.live).toBe(false);
    expect(readFileSync(join(root, FILE), "utf8")).toBe(written);
  });
});
