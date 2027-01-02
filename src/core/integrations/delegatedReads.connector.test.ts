import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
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

function serviceOf(store: IntegrationSettingsStore, offered: () => IntegrationActionSpec) {
  const binding: IntegrationBinding = {
    kind: "github",
    connections: () => [{ id: "count", account: "sam", health: "ok", actions: [offered()] }],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "3 items." }),
  };
  return new IntegrationsService({ bindings: [binding], store, projects: () => ["p-acme"] });
}

describe("a connector that changes an action and then restores it", () => {
  it("leaves an entry ended through the real service", () => {
    let offered: IntegrationActionSpec = READ;
    const service = serviceOf(
      new IntegrationSettingsStore(join(scratchDir("delegated-connector-"), "integrations")),
      () => offered,
    );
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

  it("adds an entry after a real rule edit gave the action a saved rule mark", () => {
    const store = new IntegrationSettingsStore(
      join(scratchDir("delegated-connector-"), "integrations"),
    );
    const service = serviceOf(store, () => READ);
    const choice = service.delegatedReads.view().choices[0];
    service.configure("count", { actions: { count_items: false } });
    expect(
      Object.values(store.ruleMarks()).flatMap((marks) => Object.values(marks))[0],
    ).toHaveLength(36);
    const fresh = service.delegatedReads.view().choices[0];
    expect(fresh?.revision).toBe(choice?.revision);
    const added = service.delegatedReads.add({
      project: "p-acme",
      connection: fresh?.connection ?? "",
      action: "count_items",
      revision: fresh?.revision ?? "",
      resource: { kind: "fields", fields: {} },
    });
    expect(added.entries.map((one) => one.live)).toEqual([true]);
  });

  it("still saves off, answers it and reads other integrations when the epoch record cannot be written", () => {
    const store = new IntegrationSettingsStore(
      join(scratchDir("delegated-connector-"), "integrations"),
    );
    let offered = READ;
    const service = serviceOf(store, () => offered);
    const choice = service.delegatedReads.view().choices[0];
    service.delegatedReads.add({
      project: "p-acme",
      connection: choice?.connection ?? "",
      action: "count_items",
      revision: choice?.revision ?? "",
      resource: { kind: "fields", fields: {} },
    });
    service.delegatedReads.turnOn();
    const mark = service.delegatedReads.view().mark;
    vi.spyOn(store, "writeActionEpochs").mockImplementation(() => {
      throw new Error("disk full");
    });
    offered = { ...READ, description: "Counted another way." };
    const off = service.delegatedReads.turnOff();
    expect(off).toMatchObject({ on: false, readable: true });
    expect(off.mark).not.toBe(mark);
    expect(off.entries.map((one) => one.live)).toEqual([false]);
    expect(service.view().integrations.map((one) => one.id)).toEqual(["count"]);
    expect(store.readDelegatedReads().file.on).toBe(false);
  });
});
