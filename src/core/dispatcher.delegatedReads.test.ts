import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_WINDOW_CHANNELS } from "@shared/ipc";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { asTheCommand } from "./askedFromTheCommand";
import { commandReaches } from "./axi/commandDoor";
import { type Core, startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

/**
 * Turning the delegated read policy on and editing its entries answer the
 * owner's own window and nothing else; turning it off answers any window,
 * the command and the first mate (INA-6's approved plan, part 2).
 */

const ON = "inf:integrations:delegated-reads:on" as const;
const ADD = "inf:integrations:delegated-reads:add" as const;
const REMOVE = "inf:integrations:delegated-reads:remove" as const;
const OFF = "inf:integrations:delegated-reads:off" as const;
const VIEW = "inf:integrations:delegated-reads" as const;
const REFUSED = /Only the owner can change delegated reads/;

const request = {
  project: "p-none",
  connection: "c-none",
  action: "read",
  revision: "r-none",
  resource: { kind: "fields" as const, fields: { path: ["/user"] } },
};

describe("who may change the delegated read policy", () => {
  let core: Core | undefined;

  afterEach(async () => {
    await core?.dispose();
    core = undefined;
    await catalogRefreshesSettled();
    vi.unstubAllEnvs();
  });

  let userData = "";

  /** Boots a core on its own user data folder unless the case seeded one. */
  async function booted(root = scratchDir("dispatcher-delegated-")): Promise<Core> {
    vi.stubEnv("PI_OFFLINE", "1");
    userData = root;
    core = await startCore(fakeHost(root).host);
    return core;
  }

  const policyFile = () => join(userData, "integrations", "delegated-reads.json");

  it("is off before anyone turns it on", async () => {
    const home = await booted();
    expect(await home.dispatch(VIEW, [])).toMatchObject({ on: false, readable: true, entries: [] });
  });

  it("turns on from a window, and off again from the command, moving the mark each time", async () => {
    const home = await booted();
    const on = await home.dispatch(ON, []);
    expect(on.on).toBe(true);
    const off = await asTheCommand(() => home.dispatch(OFF, [], { kind: "captain" }));
    expect(off.on).toBe(false);
    expect(off.mark).not.toBe(on.mark);
  });

  it("answers a window's request to add an entry with the policy's own refusal, not the door's", async () => {
    const home = await booted();
    await expect(home.dispatch(ADD, [request])).rejects.toThrow(/That project does not exist/);
    await expect(home.dispatch(REMOVE, ["e-none"])).rejects.toThrow(/That entry does not exist/);
  });

  it("refuses turning on, adding and removing when the command asks", async () => {
    const home = await booted();
    const asked = (run: () => Promise<unknown>) => asTheCommand(run);
    await expect(asked(() => home.dispatch(ON, [], { kind: "captain" }))).rejects.toThrow(REFUSED);
    await expect(asked(() => home.dispatch(ADD, [request], { kind: "captain" }))).rejects.toThrow(
      REFUSED,
    );
    await expect(
      asked(() => home.dispatch(REMOVE, ["e-none"], { kind: "captain" })),
    ).rejects.toThrow(REFUSED);
    expect((await home.dispatch(VIEW, [])).on).toBe(false);
  });

  it("refuses the first mate, a crewmate's computer and a panel's press for all three", async () => {
    const home = await booted();
    const actors = [
      { kind: "firstmate", wake: "captain", action: "delegated-reads-off", evidence: "asked" },
      { kind: "device", deviceId: "d-crew" },
      { kind: "captain", panel: "Spend" },
      { kind: "captain", view: "d-phone", phone: true },
    ] as const;
    for (const actor of actors) {
      await expect(home.dispatch(ON, [], actor)).rejects.toThrow(REFUSED);
      await expect(home.dispatch(ADD, [request], actor)).rejects.toThrow(REFUSED);
      await expect(home.dispatch(REMOVE, ["e-none"], actor)).rejects.toThrow(REFUSED);
    }
    expect((await home.dispatch(VIEW, [])).on).toBe(false);
  });

  it("lets a paired computer's window turn it on and off, as the owner at another desktop", async () => {
    const home = await booted();
    const window = { kind: "captain", view: "d-mac" } as const;
    expect((await home.dispatch(ON, [], window)).on).toBe(true);
    expect((await home.dispatch(OFF, [], window)).on).toBe(false);
  });

  it("lets the first mate turn it off on the owner's words, and not turn it on", async () => {
    const home = await booted();
    await home.dispatch(ON, []);
    const first = {
      kind: "firstmate",
      wake: "captain",
      action: "delegated-reads-off",
      evidence: "Turn off delegated reads",
    } as const;
    expect((await home.dispatch(OFF, [], first)).on).toBe(false);
    await expect(home.dispatch(ON, [], first)).rejects.toThrow(REFUSED);
  });

  it("keeps the three window-only requests out of what infinitary-axi reaches and the off request in", () => {
    for (const channel of OWNER_WINDOW_CHANNELS) expect(commandReaches(channel)).toBe(false);
    expect(OWNER_WINDOW_CHANNELS).toEqual([ON, ADD, REMOVE]);
    expect(commandReaches(OFF)).toBe(true);
    expect(commandReaches(VIEW)).toBe(true);
  });

  it("leaves saved policy bytes as they were for every way a request can arrive but the owner's window", async () => {
    const root = scratchDir("dispatcher-delegated-saved-");
    mkdirSync(join(root, "integrations"), { recursive: true });
    const saved = JSON.stringify({
      version: 1,
      on: true,
      mark: "saved-mark",
      entries: [
        {
          id: "e-saved",
          project: "p-none",
          connection: "c-none",
          action: "read",
          signature: "r-none",
          mark: "m",
          resource: { kind: "fields", fields: { path: ["/user"] } },
          at: 1,
        },
      ],
      decisions: [],
    });
    writeFileSync(join(root, "integrations", "delegated-reads.json"), saved, { mode: 0o600 });
    const home = await booted(root);
    // A brief, a branch name, a hook and project settings reach the home only
    // as the first mate's or a crewmate's catalog actions, and no catalog
    // action names these channels (`actionCoverage.ts`), so each distinct
    // actor an ingress stamps stands for its routes.
    const others = [
      { kind: "firstmate", wake: "captain", action: "project-setup", evidence: "asked" },
      { kind: "device", deviceId: "d-crew" },
      { kind: "captain", panel: "Spend" },
      { kind: "captain", view: "d-phone", phone: true },
    ] as const;
    for (const actor of others) {
      await expect(home.dispatch(ON, [], actor)).rejects.toThrow(REFUSED);
      await expect(home.dispatch(ADD, [request], actor)).rejects.toThrow(REFUSED);
      await expect(home.dispatch(REMOVE, ["e-saved"], actor)).rejects.toThrow(REFUSED);
    }
    for (const run of [
      () => home.dispatch(ON, [], { kind: "captain" }),
      () => home.dispatch(ADD, [request], { kind: "captain" }),
      () => home.dispatch(REMOVE, ["e-saved"], { kind: "captain" }),
    ]) {
      await expect(asTheCommand(run)).rejects.toThrow(REFUSED);
    }
    expect(readFileSync(policyFile(), "utf8")).toBe(saved);
  });

  it("adds an entry for a real project and an offered action from the window, then removes it", async () => {
    const items = scratchDir("dispatcher-delegated-items-");
    vi.stubEnv("INFINITARY_STAND_IN_INTEGRATION", items);
    const home = await booted();
    await home.dispatch("inf:repos:setup", [{ kind: "init", name: "wallet-app", key: "WAL" }]);
    const project = (await home.dispatch("inf:projects:list", [])).find((one) => one.key === "WAL");
    const view = await home.dispatch(VIEW, []);
    const choice = view.choices.find((one) => one.action === "count_items");
    expect(choice?.refusal).toBeUndefined();
    const added = await home.dispatch(ADD, [
      {
        project: project?.id ?? "",
        connection: choice?.connection ?? "",
        action: "count_items",
        revision: choice?.revision ?? "",
        resource: { kind: "fields", fields: {} },
      },
    ]);
    expect(added.entries.map((entry) => entry.action)).toEqual(["count_items"]);
    expect(JSON.parse(readFileSync(policyFile(), "utf8")).entries).toHaveLength(1);
    const removed = await home.dispatch(REMOVE, [added.entries[0]?.id ?? ""]);
    expect(removed.entries).toEqual([]);
    expect(JSON.parse(readFileSync(policyFile(), "utf8")).entries).toEqual([]);
  });
});
