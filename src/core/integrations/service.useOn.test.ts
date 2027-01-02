import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { usedOn } from "@shared/accountUseOn";
import { integrationLines } from "@shared/integrationActions";
import { SLACK_MCP_ADDRESS } from "@shared/slack";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";
import { replaceCommand } from "./connectionRows";
import { mcpService } from "./providers/mcp/runs";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore, UNCHOSEN_PROJECT } from "./store";
import { USE_ON_ROSTER_WORDS } from "./useOn";

/**
 * Use on for a connection (INF-14501's approved plan, part 4; the captain's
 * "Each account gets Use on: all projects, or ones you pick";
 * docs/integrations.md, "Use on"). Which callers a limit refuses is owned
 * by useOn.bounded.test.ts; these own how the setting is kept and shown.
 */

const READ: IntegrationActionSpec = {
  name: "read_note",
  label: "Read a note",
  effect: "reads",
  description: "Reads one note.",
  input: z.strictObject({ title: z.string() }),
};

function notesBinding(names: string[], address?: string): IntegrationBinding & { names: string[] } {
  const binding = {
    names,
    kind: "mcp" as const,
    connections: () =>
      binding.names.map((name, index) => {
        const runs = address ?? `https://notes-${index + 1}.example/mcp`;
        return {
          id: `mcp-notes-${index + 1}`,
          name,
          runs,
          service: mcpService(runs),
          account: null,
          health: "ok" as const,
          actions: [READ],
        };
      }),
    check: async () => {},
    add: async (input: unknown, claim?: (id: string) => boolean) => {
      // As the real providers do: the id is claimed before anything is saved.
      claim?.(`mcp-notes-${binding.names.length + 1}`);
      binding.names.push((input as { name: string }).name);
      return `mcp-notes-${binding.names.length}`;
    },
    remove: (id: string) => {
      binding.names = binding.names.filter((_, index) => `mcp-notes-${index + 1}` !== id);
    },
    call: async () => ({ text: "Release checklist: three items left." }),
  };
  return binding;
}

const githubBinding: IntegrationBinding = {
  kind: "github",
  identity: { id: "github", name: "GitHub" },
  connections: () => [{ id: "github", account: "octo", health: "ok" as const, actions: [READ] }],
  check: async () => {},
  remove: () => {},
  call: async () => ({ text: "Read." }),
};

const inboxBinding: IntegrationBinding = {
  kind: "inbox",
  one: { why: "The inbox is this computer's own door for notes." },
  connections: () => [{ id: "inbox", account: null, health: "ok" as const, actions: [READ] }],
  check: async () => {},
  remove: () => {},
  call: async () => ({ text: "Read." }),
};

function setup(
  names = ["Notes", "Work notes"],
  root = scratchDir("infinitary-use-on-service-"),
  address?: string,
) {
  const notes = notesBinding(names, address);
  const service = new IntegrationsService({
    bindings: [notes, githubBinding, inboxBinding],
    store: new IntegrationSettingsStore(root),
    projectOf: (taskId) => (taskId === "t-acme" ? "acme-api" : "home-site"),
  });
  /** A connection added through an add door, as the dispatcher marks it. */
  const addNew = (name: string) => service.useOn.addingDoor(() => service.add("mcp", { name }));
  const row = (name: string) =>
    service.view().integrations.find((entry) => entry.name === name) as {
      id: string;
      takesUseOn?: true;
      useOn?: string[];
      useOnUnread?: true;
      useOnUnchosen?: true;
    };
  return { root, notes, service, row, addNew };
}

describe("Use on for a connection", () => {
  it("keeps every connection saved before the setting on All projects", async () => {
    const { service, row } = setup();
    expect(row("Work notes")).toMatchObject({ takesUseOn: true });
    expect(row("Work notes").useOn).toBeUndefined();
    service.setRule(row("Work notes").id, "read_note", true);
    const answer = await service
      .forTask("t-home")
      .call("Work notes", "read_note", { title: "Release checklist" });
    expect(answer.text).toBe("Release checklist: three items left.");
  });

  it("takes none on a code host, so no project is cut off from where its code lives", () => {
    const { service, row } = setup();
    expect(row("GitHub").takesUseOn).toBeUndefined();
    expect(() => service.configure(row("GitHub").id, { useOn: ["acme-api"] })).toThrow(
      "GitHub is where projects live, so every project on it keeps reaching it; it takes no Use on.",
    );
  });

  it("takes none on the inbox, whose rule belongs to no project", () => {
    // INF-14501's approved plan, part 4: the inbox stays untouched.
    const { service } = setup();
    const inbox = service.view().integrations.find((entry) => entry.kind === "inbox");
    expect(inbox?.takesUseOn).toBeUndefined();
    expect(() => service.configure(inbox?.id ?? "", { useOn: ["acme-api"] })).toThrow(
      "takes no Use on: its rule belongs to no project, so a limit would stop it.",
    );
  });

  it("shows a saved limit, and a save of All projects forgets it", async () => {
    const { service, row } = setup();
    service.configure(row("Work notes").id, { useOn: ["acme-api", "acme-api", "home-site"] });
    expect(row("Work notes").useOn).toEqual(["acme-api", "home-site"]);
    expect(row("Notes").useOn).toBeUndefined();
    service.configure(row("Work notes").id, { useOn: null });
    expect(row("Work notes").useOn).toBeUndefined();
    expect(row("Work notes").useOnUnread).toBeUndefined();
    service.setRule(row("Work notes").id, "read_note", true);
    const answer = await service
      .forTask("t-elsewhere")
      .call("Work notes", "read_note", { title: "Release checklist" });
    expect(answer.text).toBe("Release checklist: three items left.");
  });

  it("names a limited connection to the first mate with its note", () => {
    const { service, row } = setup();
    service.configure(row("Work notes").id, { useOn: ["acme-api"] });
    const entries = service.roster();
    expect(entries.find((entry) => entry.name === "Work notes")?.useOn).toBe(USE_ON_ROSTER_WORDS);
    expect(entries.find((entry) => entry.name === "Notes")?.useOn).toBeUndefined();
    const line = service.rosterLine() ?? "";
    expect(line).toContain("Work notes (limited by Use on)");
    expect(line.split(USE_ON_ROSTER_WORDS)).toHaveLength(2);
  });

  it("shows the first mate a connection's projects and leaves a trail for each Use on change", () => {
    // The first mate reads the list before it replaces it, and each applied
    // catalog change leaves a feed line (docs/orchestrator-contract.md).
    const { service, row } = setup();
    const line = integrationLines["integration-settings"];
    const id = row("Work notes").id;
    const before = service.view();
    const limited = service.configure(id, { useOn: ["acme-api"] });
    expect(line.trailOf([id, { useOn: ["acme-api"] }], limited, before)).toEqual({
      id: "Work notes",
    });
    const brief = line.readValue(limited) as { integrations: Record<string, unknown>[] };
    expect(brief.integrations.find((entry) => entry.name === "Work notes")?.useOn).toEqual([
      "acme-api",
    ]);
    expect(brief.integrations.find((entry) => entry.name === "Notes")).not.toHaveProperty("useOn");
    const same = service.configure(id, { useOn: ["acme-api"] });
    expect(line.trailOf([id, { useOn: ["acme-api"] }], same, limited)).toBeNull();
    const everywhere = service.configure(id, { useOn: null });
    expect(line.trailOf([id, { useOn: null }], everywhere, same)).toEqual({ id: "Work notes" });
  });

  it("keeps a limit through Edit command and an unreadable connections record, which give the row a new reference", async () => {
    const replacements: Record<string, (root: string, id: string) => void> = {
      "Edit command": (root, id) => {
        const store = new IntegrationSettingsStore(root);
        const ref = store.connections()[id]?.ref ?? "";
        const connection = {
          id,
          name: "Work notes",
          runs: "https://notes-2.example/mcp",
          account: null,
          health: "ok" as const,
          actions: [READ],
        };
        replaceCommand(store, { connection, ref }, () => {});
      },
      "an unreadable connections record": (root) =>
        writeFileSync(join(root, "connections.json"), "{ not json"),
    };
    for (const [how, replace] of Object.entries(replacements)) {
      const { root, service, row } = setup();
      const id = row("Work notes").id;
      service.configure(id, { useOn: ["acme-api"] });
      service.setRule(id, "read_note", true);
      replace(root, id);
      const after = setup(undefined, root);
      expect(after.row("Work notes").useOn, how).toEqual(["acme-api"]);
      const refused = await after.service
        .forTask("t-home")
        .call("Work notes", "read_note", { title: "Release checklist" });
      expect(refused.text, how).toContain("Work notes's Use on leaves out this task's project");
    }
  });

  it("lists only the connections a task may reach when it names their shared service", async () => {
    const { service, row } = setup(["Slack", "Slack Harbour"], undefined, SLACK_MCP_ADDRESS);
    service.configure(row("Slack Harbour").id, { useOn: ["acme-api"] });
    const home = await service.forTask("t-home").call("Slack", "read_note", { title: "Rehearsal" });
    expect(home.text).toContain(
      '"Slack" names a service, and the app never picks a connection by it.',
    );
    expect(home.text).not.toContain("Slack Harbour");
    const acme = await service.forTask("t-acme").call("Slack", "read_note", { title: "Rehearsal" });
    expect(acme.text).toContain('"Slack" names a service with 2 connections');
    expect(acme.text).toContain("Slack Harbour");
  });

  it("names no connection a task may not reach when its name matches nothing", async () => {
    // INF-14501's approved plan, part 4: the crew's roster leaves out accounts its project may not use.
    const { service, row } = setup();
    service.configure(row("Work notes").id, { useOn: ["acme-api"] });
    const home = await service.forTask("t-home").call("Calendar", "read_note", { title: "Today" });
    expect(home.text).toMatch(/Connected: .*\bNotes\b/);
    expect(home.text).not.toContain("Work notes");
    const acme = await service.forTask("t-acme").call("Calendar", "read_note", { title: "Today" });
    expect(acme.text).toContain("Work notes");
  });

  it("starts nothing when the captain clicks an ask kept before the limit", async () => {
    // docs/integrations.md, "Use on": checked before any rule, yes or start of the place, on a kept ask too.
    const { root, notes } = setup();
    const started: string[] = [];
    notes.prepare = async (id: string) => {
      started.push(id);
    };
    const kept: IntegrationAsk[] = [];
    const service = new IntegrationsService({
      bindings: [notes],
      store: new IntegrationSettingsStore(root),
      asks: {
        keep: () => undefined,
        take: () => ({ refused: "not kept" }),
        record: () => {},
        keepForFirstmate: (ask) => {
          kept.push(ask);
          return `integration-ask-${ask.id}`;
        },
      },
    });
    const id = service.view().integrations.find((entry) => entry.name === "Work notes")?.id ?? "";
    const input = { title: "Release checklist" };
    await service.call({ kind: "firstmate" }, "Work notes", "read_note", input, "Sam asked");
    expect(kept).toHaveLength(1);
    started.length = 0;
    service.configure(id, { useOn: ["acme-api"] });
    const sent = await service.sendTaken("host-row", { ask: kept[0] as IntegrationAsk }, "once");
    expect(sent.outcome).toMatchObject({
      kind: "refused",
      why: expect.stringContaining("Work notes's Use on lists only some projects"),
    });
    expect(started).toEqual([]);
  });

  it("keeps every other connection refused after an unreadable file, until each is saved again", async () => {
    const { root, service, row } = setup();
    writeFileSync(join(root, "use-on.json"), "{ not json");
    expect(row("Notes").useOnUnread).toBe(true);
    expect(row("Work notes").useOnUnread).toBe(true);
    service.configure(row("Notes").id, { useOn: null });
    expect(row("Notes").useOnUnread).toBeUndefined();
    expect(row("Work notes").useOnUnread).toBe(true);
    const refused = await service
      .forTask("t-acme")
      .call("Work notes", "read_note", { title: "Release checklist" });
    expect(refused.text).toContain("could not read which projects may use Work notes");
    service.configure(row("Work notes").id, { useOn: ["acme-api"] });
    expect(row("Work notes")).toMatchObject({ useOn: ["acme-api"] });
    expect(row("Work notes").useOnUnread).toBeUndefined();
  });

  it("forgets a removed connection's limit", async () => {
    const { root, service, row } = setup();
    const id = row("Work notes").id;
    service.configure(id, { useOn: ["acme-api"] });
    await service.remove(id);
    const file = join(root, "use-on.json");
    expect(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}).toEqual({});
  });

  // INAF-6's part 4 (Use on at add): a connection just added serves no task until the captain picks.
  it("serves no project on a connection just added until the captain chooses its Use on", async () => {
    const { root, service, row, addNew } = setup();
    const added = await addNew("Fresh notes");
    expect(row("Fresh notes")).toMatchObject({
      id: added.id,
      takesUseOn: true,
      useOnUnchosen: true,
    });
    expect(row("Fresh notes").useOn).toBeUndefined();
    expect(row("Notes").useOnUnchosen).toBeUndefined();
    service.setRule(added.id, "read_note", true);
    for (const task of ["t-acme", "t-home"]) {
      const refused = await service
        .forTask(task)
        .call("Fresh notes", "read_note", { title: "Release checklist" });
      expect(refused).toMatchObject({ refused: "refused" });
      expect(refused.text).toContain("serves no project until the captain chooses its Use on");
    }
    // Reopened from the same folder, the row is still unchosen.
    const again = new IntegrationsService({
      bindings: [notesBinding(["Notes", "Work notes", "Fresh notes"])],
      store: new IntegrationSettingsStore(root),
      projectOf: () => "acme-api",
    });
    expect(again.view().integrations.find((entry) => entry.name === "Fresh notes")).toMatchObject({
      useOnUnchosen: true,
    });
    service.configure(added.id, { useOn: ["acme-api"] });
    expect(row("Fresh notes").useOnUnchosen).toBeUndefined();
    const acme = await service
      .forTask("t-acme")
      .call("Fresh notes", "read_note", { title: "Release checklist" });
    expect(acme.text).toBe("Release checklist: three items left.");
    const home = await service
      .forTask("t-home")
      .call("Fresh notes", "read_note", { title: "Release checklist" });
    expect(home.text).toContain("Fresh notes's Use on leaves out this task's project");
  });

  it("serves every project once the captain chooses All projects for a connection just added", async () => {
    const { service, row, addNew } = setup();
    const added = await addNew("Fresh notes");
    service.setRule(added.id, "read_note", true);
    service.configure(added.id, { useOn: null });
    expect(row("Fresh notes").useOnUnchosen).toBeUndefined();
    expect(row("Fresh notes").useOn).toBeUndefined();
    const answer = await service
      .forTask("t-home")
      .call("Fresh notes", "read_note", { title: "Release checklist" });
    expect(answer.text).toBe("Release checklist: three items left.");
  });

  it("keeps the limit a connection already had when another is added", async () => {
    const { service, row, addNew } = setup();
    service.configure(row("Work notes").id, { useOn: ["acme-api"] });
    await addNew("Fresh notes");
    expect(row("Work notes")).toMatchObject({ useOn: ["acme-api"] });
    expect(row("Work notes").useOnUnchosen).toBeUndefined();
  });

  it("leaves a code host's connection without an unchosen state when another is added", async () => {
    const { row, addNew } = setup();
    await addNew("Fresh notes");
    expect(row("GitHub").useOnUnchosen).toBeUndefined();
  });

  it("marks each row once when adds overlap, so a later add changes no other row's saved choice", async () => {
    const { root, service, row, addNew } = setup();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = service.useOn.addingDoor(async () => {
      await gate;
      return service.add("mcp", { name: "Second notes" });
    });
    const fresh = await addNew("Fresh notes");
    expect(row("Fresh notes").useOnUnchosen).toBe(true);
    service.configure(fresh.id, { useOn: null });
    service.configure(row("Work notes").id, { useOn: ["acme-api"] });
    release();
    const second = await slow;
    expect(row("Fresh notes").useOnUnchosen).toBeUndefined();
    expect(row("Fresh notes").useOn).toBeUndefined();
    expect(row("Work notes").useOn).toEqual(["acme-api"]);
    expect(row("Second notes").useOnUnchosen).toBe(true);
    // As saved: the first add's All projects and the earlier limit stand, and only the second add is unchosen.
    const saved = new IntegrationSettingsStore(root).readUseOn();
    expect(saved).toEqual({
      [row("Work notes").id]: ["acme-api"],
      [second.id]: "unchosen",
    });
  });

  it("saves nothing when the denial cannot be saved before the provider saves the row, so no restart reads it as All projects", async () => {
    const { root, notes, service, row, addNew } = setup();
    service.configure(row("Work notes").id, { useOn: ["acme-api"] });
    const write = vi
      .spyOn(IntegrationSettingsStore.prototype, "writeUseOn")
      .mockImplementationOnce(() => {
        throw new Error("disk full");
      });
    await expect(addNew("Fresh notes")).rejects.toThrow("Nothing was added");
    write.mockRestore();
    expect(notes.names).toEqual(["Notes", "Work notes"]);
    expect(service.view().integrations.map((entry) => entry.name)).not.toContain("Fresh notes");
    // A fresh service over the same folder and place finds no such connection, and the old limit kept.
    const again = new IntegrationsService({
      bindings: [notesBinding(notes.names)],
      store: new IntegrationSettingsStore(root),
      projectOf: () => "acme-api",
    });
    const names = again.view().integrations.map((entry) => entry.name);
    expect(names).not.toContain("Fresh notes");
    expect(again.view().integrations.find((entry) => entry.name === "Work notes")).toMatchObject({
      useOn: ["acme-api"],
    });
  });

  /** A service over the same folder and the same places, as after a restart. */
  const restarted = (root: string, names: string[]) =>
    new IntegrationsService({
      bindings: [notesBinding(names), githubBinding, inboxBinding],
      store: new IntegrationSettingsStore(root),
      projectOf: () => "acme-api",
    });
  const unchosenIn = (service: IntegrationsService, name: string) =>
    service.view().integrations.find((entry) => entry.name === name)?.useOnUnchosen;

  it("holds the denial on a row whose removal fails, through a restart", async () => {
    const { root, notes, service, row, addNew } = setup();
    await addNew("Fresh notes");
    const removal = vi.spyOn(notes, "remove").mockImplementation(() => {
      throw new Error("not removable");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await service.remove(row("Fresh notes").id);
    removal.mockRestore();
    warn.mockRestore();
    expect(row("Fresh notes").useOnUnchosen).toBe(true);
    expect(() => service.useOn.refuseUnchosen(row("Fresh notes").id)).toThrow("no Use on chosen");
    // The refusal is saved, in the shape the prior reader refuses: nothing waits on memory.
    expect(new IntegrationSettingsStore(root).readUseOn()?.[row("Fresh notes").id]).toBe(
      "unchosen",
    );
    expect(unchosenIn(restarted(root, notes.names), "Fresh notes")).toBe(true);
  });

  it("holds only the failing add when adds overlap, and leaves the other add's reserved row alone", async () => {
    const { root, service, row, addNew } = setup();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = service.useOn.addingDoor(async () => {
      const added = await service.add("mcp", { name: "Second notes" });
      await gate;
      return added;
    });
    await vi.waitFor(() =>
      expect(service.view().integrations.map((entry) => entry.name)).toContain("Second notes"),
    );
    const write = vi
      .spyOn(IntegrationSettingsStore.prototype, "writeUseOn")
      .mockImplementationOnce(() => {
        throw new Error("disk full");
      });
    await expect(addNew("Fresh notes")).rejects.toThrow("Nothing was added");
    write.mockRestore();
    const second = row("Second notes");
    expect(second.useOnUnchosen).toBe(true);
    release();
    await slow;
    expect(service.view().integrations.map((entry) => entry.name)).not.toContain("Fresh notes");
    expect(new IntegrationSettingsStore(root).readUseOn()?.[second.id]).toBe("unchosen");
  });

  it("saves the row's denial, readable by the prior reader, before the provider saves the row, and leaves none for an add that fails", async () => {
    const { root, notes, service, addNew } = setup();
    const add = notes.add as NonNullable<typeof notes.add>;
    let seen: unknown;
    notes.add = async (input, claim) => {
      // The moment before the provider saves: the entry for the id it claimed is already on disk.
      const claimed = (id: string) => {
        const held = claim?.(id) ?? true;
        seen = JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"));
        return held;
      };
      return add(input, claimed);
    };
    await addNew("Fresh notes");
    expect(seen).toEqual({ "mcp-notes-3": [UNCHOSEN_PROJECT] });
    notes.add = async (_input, claim) => {
      claim?.("mcp-notes-4");
      throw new Error("the server did not answer");
    };
    await expect(addNew("Failed notes")).rejects.toThrow("the server did not answer");
    expect(new IntegrationSettingsStore(root).readUseOn()?.["mcp-notes-4"]).toBeUndefined();
    expect(service.view().integrations.map((entry) => entry.name)).not.toContain("Failed notes");
  });

  it("saves the denial before a fresh bot's row when its token comes through the Secrets field, and leaves none when the add fails", async () => {
    const { root, notes, service, row } = setup();
    let seen: unknown;
    let fail = false;
    notes.keyField = {
      id: "notes",
      takes: "a token",
      target: async () => ({
        name: "Notes",
        field: "Token",
        sentTo: [],
        adds: true,
        replaces: false,
        at: () => null,
        give: async (_key: unknown, claim: (id: string) => boolean) => {
          claim("mcp-notes-3");
          seen = JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"));
          if (fail) throw new Error("the service refused the token");
          notes.names.push("Fresh bot");
        },
      }),
      holding: () => [],
    } as unknown as typeof notes.keyField;
    const place = service.keyHandOver.places().find((entry) => entry.id === "notes");
    const give = async () => {
      const target = await place?.find({ with: {} }, { kind: "firstmate" });
      if (!target || "refused" in target) throw new Error("no target");
      await target.give({ value: Buffer.from("t"), keep: () => "" } as never);
    };
    await give();
    expect(seen).toEqual({ "mcp-notes-3": [UNCHOSEN_PROJECT] });
    expect(row("Fresh bot").useOnUnchosen).toBe(true);
    notes.names.pop();
    fail = true;
    await expect(give()).rejects.toThrow("the service refused the token");
    expect(new IntegrationSettingsStore(root).readUseOn()?.["mcp-notes-3"]).toBeUndefined();
  });

  it("keeps a finished add's first choice the captain's while the scope file cannot be read, and older connections keep ordinary recovery", async () => {
    const { root, service, row, addNew } = setup();
    await addNew("Fresh notes");
    writeFileSync(join(root, "use-on.json"), "{ not json");
    expect(row("Fresh notes")).toMatchObject({ takesUseOn: true, useOnUnchosen: true });
    expect(() => service.useOn.refuseUnchosen(row("Fresh notes").id)).toThrow(
      /first choice|chooses|captain/i,
    );
    expect(row("Notes")).toMatchObject({ takesUseOn: true, useOnUnread: true });
    expect(() => service.useOn.refuseUnchosen(row("Notes").id)).not.toThrow();
    // The captain's save starts the record again; only the older connection stays unread.
    service.configure(row("Fresh notes").id, { useOn: ["acme-api"] });
    expect(row("Fresh notes").useOn).toEqual(["acme-api"]);
    expect(row("Notes")).toMatchObject({ useOnUnread: true });
  });

  it("keeps the first of two connections added before any choice unchosen when the scope file cannot be read", async () => {
    const { root, service, row, addNew } = setup();
    await addNew("First fresh");
    await addNew("Second fresh");
    writeFileSync(join(root, "use-on.json"), "{ not json");
    for (const name of ["First fresh", "Second fresh"]) {
      expect(row(name)).toMatchObject({ useOnUnchosen: true });
      expect(() => service.useOn.refuseUnchosen(row(name).id)).toThrow();
    }
    expect(row("Notes")).toMatchObject({ useOnUnread: true });
  });

  it("drops the saved list once every first choice is made, All projects included", async () => {
    const { root, service, row, addNew } = setup();
    await addNew("Fresh notes");
    const store = new IntegrationSettingsStore(root);
    expect(store.readUseOnPending()).toBeDefined();
    service.configure(row("Fresh notes").id, { useOn: null });
    expect(store.readUseOnPending()).toBeUndefined();
    expect(row("Fresh notes").useOnUnchosen).toBeUndefined();
    writeFileSync(join(root, "use-on.json"), "{ not json");
    expect(row("Fresh notes")).toMatchObject({ useOnUnread: true });
  });

  it("keeps a first choice the captain saved while its add is still running, and a late removal of an old row never erases a replacement's denial", async () => {
    const { root, notes, service, row } = setup();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const door = service.useOn.addingDoor(async () => {
      const added = await service.add("mcp", { name: "Fresh notes" });
      await gate;
      return added;
    });
    await vi.waitFor(() =>
      expect(service.view().integrations.map((entry) => entry.name)).toContain("Fresh notes"),
    );
    const id = row("Fresh notes").id;
    // A removal of an earlier row with this id finishes late, while the replacement's row is not visible.
    notes.names.pop();
    service.useOn.forget(id);
    expect(new IntegrationSettingsStore(root).readUseOn()?.[id]).toBe("unchosen");
    notes.names.push("Fresh notes");
    service.configure(id, { useOn: null });
    release();
    await door;
    expect(service.view().integrations.map((entry) => entry.name)).toContain("Fresh notes");
    expect(row("Fresh notes").useOnUnchosen).toBeUndefined();
    expect(unchosenIn(restarted(root, notes.names), "Fresh notes")).toBeUndefined();
  });

  it("keeps the denial of a row that survived its removal", async () => {
    const { root, notes, service, row, addNew } = setup();
    await addNew("Fresh notes");
    const id = row("Fresh notes").id;
    const removal = vi.spyOn(notes, "remove").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await service.remove(id);
    removal.mockRestore();
    expect(new IntegrationSettingsStore(root).readUseOn()?.[id]).toBe("unchosen");
    expect(row("Fresh notes").useOnUnchosen).toBe(true);
  });

  it("does not start an add whose list of what was there cannot be saved, so nothing is added", async () => {
    const { notes, service } = setup();
    const write = vi
      .spyOn(IntegrationSettingsStore.prototype, "writeUseOnPending")
      .mockImplementation(() => {
        throw new Error("disk full");
      });
    const add = vi.fn(async () => service.add("mcp", { name: "Fresh notes" }));
    await expect(service.useOn.addingDoor(add)).rejects.toThrow("Nothing was added");
    write.mockRestore();
    expect(add).not.toHaveBeenCalled();
    expect(notes.names).toEqual(["Notes", "Work notes"]);
  });

  it("starts no add while the scope file cannot be read, since no denial can be recorded before the provider saves", async () => {
    const { root, service, row, addNew } = setup();
    writeFileSync(join(root, "use-on.json"), "{ not json");
    await expect(addNew("Fresh notes")).rejects.toThrow("Nothing was added");
    expect(service.view().integrations.map((entry) => entry.name)).not.toContain("Fresh notes");
    expect(readFileSync(join(root, "use-on.json"), "utf8")).toBe("{ not json");
    expect(row("Notes").useOnUnread).toBe(true);
  });

  it("keeps an add the provider saved before it was interrupted unchosen after a restart, though the record never heard of it", () => {
    const { root, notes } = setup();
    // The list written before the add began, and a row the provider saved after it.
    new IntegrationSettingsStore(root).writeUseOnPending(["mcp-notes-1", "mcp-notes-2"]);
    const after = restarted(root, [...notes.names, "Fresh notes"]);
    expect(unchosenIn(after, "Fresh notes")).toBe(true);
    expect(unchosenIn(after, "Work notes")).toBeUndefined();
    const id = after.view().integrations.find((entry) => entry.name === "Fresh notes")?.id ?? "";
    expect(() => after.useOn.refuseUnchosen(id)).toThrow("no Use on chosen");
    // The next add records it first, so the list it writes anew never forgets it.
    const next = restarted(root, [...notes.names, "Fresh notes"]);
    return next.useOn
      .addingDoor(() => next.add("mcp", { name: "Later notes" }))
      .then(() => {
        expect(new IntegrationSettingsStore(root).readUseOn()?.[id]).toBe("unchosen");
        expect(unchosenIn(restarted(root, [...notes.names, "Fresh notes"]), "Fresh notes")).toBe(
          true,
        );
      });
  });

  it("keeps the captain the first to choose through a recovered scope file, and writes the row unchosen when the file is rebuilt", async () => {
    const { root, notes, row } = setup();
    writeFileSync(join(root, "use-on.json"), "{ not json");
    // An add the provider saved a row for, interrupted before its entry could be written.
    new IntegrationSettingsStore(root).writeUseOnPending(["mcp-notes-1", "mcp-notes-2"]);
    notes.names.push("Fresh notes");
    const id = row("Fresh notes").id;
    // Through a restart with the file still unreadable, and with a restored file that never named it.
    const again = restarted(root, notes.names);
    expect(unchosenIn(again, "Fresh notes")).toBe(true);
    expect(() => again.useOn.refuseUnchosen(id)).toThrow("no Use on chosen");
    writeFileSync(join(root, "use-on.json"), "{}");
    const restored = restarted(root, notes.names);
    expect(unchosenIn(restored, "Fresh notes")).toBe(true);
    expect(() => restored.useOn.refuseUnchosen(id)).toThrow("no Use on chosen");
    // The guard the first mate's write goes through (called directly, not through dispatch) refuses, and the file stays as it was.
    expect(JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"))).toEqual({});
    // A file that cannot be read, saved by the captain on another row, writes this row unchosen, not unread.
    writeFileSync(join(root, "use-on.json"), "{ not json");
    const recovering = restarted(root, notes.names);
    recovering.configure(row("Work notes").id, { useOn: null });
    expect(JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"))[id]).toEqual([
      UNCHOSEN_PROJECT,
    ]);
    expect(unchosenIn(recovering, "Fresh notes")).toBe(true);
    // A chosen list is the choice now and after a restart.
    recovering.configure(id, { useOn: ["acme-api"] });
    expect(
      restarted(root, notes.names)
        .view()
        .integrations.find((e) => e.id === id),
    ).toMatchObject({ useOn: ["acme-api"] });
  });

  it("keeps the captain the first to choose when a rebuilt record left the new row unread, after the next add settles", async () => {
    const { root, notes } = setup();
    new IntegrationSettingsStore(root).writeUseOnPending(["mcp-notes-1", "mcp-notes-2"]);
    const names = [...notes.names, "Fresh notes"];
    const id = restarted(root, names)
      .view()
      .integrations.find((entry) => entry.name === "Fresh notes")?.id as string;
    writeFileSync(join(root, "use-on.json"), JSON.stringify({ [id]: "unread" }));
    const next = restarted(root, names);
    await next.useOn.addingDoor(() => next.add("mcp", { name: "Later notes" }));
    // The list is gone now, so only the entry says the first choice is still the captain's.
    expect(new IntegrationSettingsStore(root).readUseOn()?.[id]).toBe("unchosen");
    expect(() => next.useOn.refuseUnchosen(id)).toThrow("no Use on chosen");
  });

  it("leaves a row unchosen when the other settings sent with its first choice cannot be saved", () => {
    const { root, notes } = setup();
    new IntegrationSettingsStore(root).writeUseOnPending(["mcp-notes-1", "mcp-notes-2"]);
    const names = [...notes.names, "Fresh notes"];
    const fresh = restarted(root, names);
    const id = fresh.view().integrations.find((entry) => entry.name === "Fresh notes")?.id ?? "";
    const write = vi.spyOn(IntegrationSettingsStore.prototype, "write").mockImplementation(() => {
      throw new Error("disk full");
    });
    try {
      expect(() => fresh.configure(id, { useOn: ["acme-api"], paused: true })).toThrow("disk full");
    } finally {
      write.mockRestore();
    }
    expect(unchosenIn(fresh, "Fresh notes")).toBe(true);
  });

  it("keeps a recovered unread row refused when its first All projects save fails at the last write", () => {
    const { root, notes } = setup();
    new IntegrationSettingsStore(root).writeUseOnPending(["mcp-notes-1", "mcp-notes-2"]);
    const names = [...notes.names, "Fresh notes"];
    const fresh = restarted(root, names);
    const id = fresh.view().integrations.find((entry) => entry.name === "Fresh notes")?.id ?? "";
    writeFileSync(join(root, "use-on.json"), JSON.stringify({ [id]: "unread" }));
    const real = IntegrationSettingsStore.prototype.writeUseOn;
    const write = vi
      .spyOn(IntegrationSettingsStore.prototype, "writeUseOn")
      .mockImplementation(function (this: IntegrationSettingsStore, value) {
        // Only the write that drops the row's denial fails; the denial and the list before it are written.
        if (value[id] === undefined) throw new Error("disk full");
        real.call(this, value);
      });
    try {
      expect(() => fresh.configure(id, { useOn: null })).toThrow("disk full");
    } finally {
      write.mockRestore();
    }
    const again = restarted(root, names);
    expect(unchosenIn(again, "Fresh notes")).toBe(true);
    expect(() => again.useOn.refuseUnchosen(id)).toThrow("no Use on chosen");
  });

  it("saves a picker-only choice without writing the other settings, and refuses a scope on a code host before any other setting", () => {
    const { root, notes } = setup();
    new IntegrationSettingsStore(root).writeUseOnPending(["mcp-notes-1", "mcp-notes-2"]);
    const names = [...notes.names, "Fresh notes"];
    const fresh = restarted(root, names);
    const id = fresh.view().integrations.find((entry) => entry.name === "Fresh notes")?.id ?? "";
    const write = vi.spyOn(IntegrationSettingsStore.prototype, "write").mockImplementation(() => {
      throw new Error("disk full");
    });
    try {
      fresh.configure(id, { useOn: ["acme-api"] });
    } finally {
      write.mockRestore();
    }
    expect(fresh.view().integrations.find((entry) => entry.id === id)?.useOn).toEqual(["acme-api"]);
    const github = fresh.view().integrations.find((entry) => entry.name === "GitHub")?.id ?? "";
    expect(() => fresh.configure(github, { paused: true, useOn: ["acme-api"] })).toThrow(
      "takes no Use on",
    );
    expect(fresh.view().integrations.find((entry) => entry.id === github)?.paused).toBeFalsy();
  });

  it("makes the first All projects one outcome: a failed save leaves the row unchosen, and a saved one holds after a restart", async () => {
    const { root, notes, service, row } = setup();
    // The record cannot be read, so only the list saved before the add keeps the surviving row unchosen.
    writeFileSync(join(root, "use-on.json"), "{ not json");
    // An add the provider saved a row for, interrupted before its entry could be written.
    new IntegrationSettingsStore(root).writeUseOnPending(["mcp-notes-1", "mcp-notes-2"]);
    notes.names.push("Fresh notes");
    const id = row("Fresh notes").id;
    for (const step of ["writeUseOn", "writeUseOnPending"] as const) {
      const write = vi.spyOn(IntegrationSettingsStore.prototype, step).mockImplementation(() => {
        throw new Error("disk full");
      });
      try {
        expect(() => service.configure(id, { useOn: null })).toThrow("disk full");
      } finally {
        write.mockRestore();
      }
      expect(unchosenIn(service, "Fresh notes")).toBe(true);
      expect(unchosenIn(restarted(root, notes.names), "Fresh notes")).toBe(true);
    }
    service.configure(id, { useOn: null });
    expect(unchosenIn(service, "Fresh notes")).toBeUndefined();
    const again = restarted(root, notes.names);
    expect(unchosenIn(again, "Fresh notes")).toBeUndefined();
    expect(again.view().integrations.find((entry) => entry.id === id)?.useOn).toBeUndefined();
  });

  it("saves a connection just added as a list a version without unchosen still reads", async () => {
    const { root, service, row, addNew } = setup();
    service.configure(row("Work notes").id, { useOn: ["acme-api"] });
    await addNew("Fresh notes");
    const saved = JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"));
    expect(saved).toEqual({
      [row("Work notes").id]: ["acme-api"],
      [row("Fresh notes").id]: [UNCHOSEN_PROJECT],
    });
    // The prior reader's own shape: every value a non-empty list of project ids or "unread".
    const prior = z.record(
      z.string().min(1).max(64),
      z.union([z.array(z.string().min(1).max(128)).min(1).max(200), z.literal("unread")]),
    );
    const read: Record<string, readonly string[] | "unread"> = prior.parse(saved);
    const reach = (id: string, project: string) =>
      usedOn(read[id] === "unread" ? undefined : read[id], project);
    // What the prior reader does with each entry: the saved limit still limits, and the
    // new row serves no project, since no project has the id it holds.
    expect(reach(row("Work notes").id, "acme-api")).toBe(true);
    expect(reach(row("Work notes").id, "home-site")).toBe(false);
    for (const project of ["acme-api", "home-site"])
      expect(reach(row("Fresh notes").id, project)).toBe(false);
  });

  it("serves a panel only where its own manifest declares the connection, while it is unchosen", async () => {
    const { service, addNew } = setup();
    const added = await addNew("Fresh notes");
    service.setRule(added.id, "read_note", true);
    const panel = {
      key: "workspace:notes",
      title: "Notes board",
      uses: [{ integration: "Fresh notes", actions: ["read_note"], why: "Shows notes." }],
    };
    const call = (uses: typeof panel.uses) =>
      service
        .forPanel({ ...panel, uses })
        .call("Fresh notes", "read_note", { title: "Release checklist" });
    expect(await call([])).toMatchObject({ refused: "refused" });
    expect((await call(panel.uses)).text).toBe("Release checklist: three items left.");
  });
});
