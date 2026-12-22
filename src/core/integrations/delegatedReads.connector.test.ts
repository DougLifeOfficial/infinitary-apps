import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore } from "./store";

/**
 * An entry ended by a connector that changed an action stays ended when the
 * connector restores it, through the real service and with no policy write
 * (the captain's choice on INA-8's review, "Keep ended entries ended now").
 */

const READ: IntegrationActionSpec = {
  name: "count_items",
  label: "Count the items",
  effect: "reads",
  description: "How many items there are.",
  input: z.strictObject({}),
  yields: "none",
};

describe("a connector that changes an action and then restores it", () => {
  it("leaves an entry ended through the real service", () => {
    let offered: IntegrationActionSpec = READ;
    const binding: IntegrationBinding = {
      kind: "github",
      connections: () => [{ id: "count", account: "sam", health: "ok", actions: [offered] }],
      check: async () => {},
      remove: () => {},
      call: async () => ({ text: "3 items." }),
    };
    const service = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(join(scratchDir("delegated-connector-"), "integrations")),
      projects: () => ["p-acme"],
    });
    const choice = service.delegatedReads
      .view()
      .choices.find((one) => one.action === "count_items");
    const added = service.delegatedReads.add({
      project: "p-acme",
      connection: choice?.connection ?? "",
      action: "count_items",
      revision: choice?.revision ?? "",
      resource: { kind: "fields", fields: {} },
    });
    expect(added.entries.map((one) => one.live)).toEqual([true]);
    offered = { ...READ, description: "How many items there were, counted again." };
    expect(service.delegatedReads.view().entries.map((one) => one.live)).toEqual([false]);
    offered = READ;
    expect(service.delegatedReads.view().entries.map((one) => one.live)).toEqual([false]);
  });
});
