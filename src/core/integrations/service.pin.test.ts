import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationAskStore } from "./askStore";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";
import { mcpService } from "./providers/mcp/runs";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore } from "./store";

/**
 * A connection pinned to one computer (INAF-6's approved plan, part 5, the
 * captain's "Only tasks running on" in Use on's picker; docs/integrations.md,
 * "Use on"): which doors a pin refuses is owned here, and the same journey
 * over the real work link is `placed/placedOutside.pin.test.ts`.
 */

const READ: IntegrationActionSpec = {
  name: "read_note",
  label: "Read a note",
  effect: "reads",
  description: "Reads one note.",
  input: z.strictObject({ title: z.string() }),
};

const LAPTOP = "dev-laptop";
const RACK = "dev-rack";
const OFFLINE_PHONE = "dev-phone";
const NAMES: Record<string, string> = {
  [LAPTOP]: "D_Laptop",
  [RACK]: "Dinkcrew",
  [OFFLINE_PHONE]: "Pocket",
};
/** The home's own record of where each task runs: a computer id, or null for the home itself. */
const PLACED: Record<string, string | null> = {
  "t-laptop": LAPTOP,
  "t-rack": RACK,
  "t-home": null,
};

/** An approval store that keeps asks in memory, as the task record does. */
function memoryAsks(): IntegrationAskStore {
  const asks = new Map<string, IntegrationAsk>();
  return {
    keep: (_taskId, ask) => {
      asks.set(ask.id, ask);
    },
    keepForFirstmate: (ask) => {
      asks.set(ask.id, ask);
      return `card-${ask.id}`;
    },
    keepForPanel: (ask) => {
      asks.set(ask.id, ask);
      return { card: `card-${ask.id}` };
    },
    take: (_taskId, askId) => {
      const ask = asks.get(askId);
      if (!ask) return { refused: "no such ask" };
      asks.delete(askId);
      return { ask };
    },
    record: () => {},
    allow: () => {},
    allowances: () => [],
  };
}

function setup() {
  const calls: string[] = [];
  const binding: IntegrationBinding = {
    kind: "mcp",
    connections: () =>
      ["Notes", "Work notes"].map((name, index) => {
        const runs = `https://notes-${index + 1}.example/mcp`;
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
    remove: () => {},
    call: async (_id, _action, input) => {
      calls.push(JSON.stringify(input));
      return { text: "Release checklist: three items left." };
    },
  };
  const root = scratchDir("infinitary-pin-service-");
  const service = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(root),
    asks: memoryAsks(),
    projectOf: () => "acme-api",
    placement: {
      of: (taskId) => PLACED[taskId] ?? null,
      name: (id) => NAMES[id],
      takesWork: (id) => id !== OFFLINE_PHONE,
    },
  });
  const id = (name: string) =>
    service.view().integrations.find((entry) => entry.name === name)?.id as string;
  // Always allowed, so only the pin can stop a call.
  service.setRule(id("Notes"), "read_note", true);
  service.setRule(id("Work notes"), "read_note", true);
  return { root, service, id, calls };
}

const read = { title: "Release checklist" };

describe("a connection pinned to one computer", () => {
  it("answers a task on that computer through its work link", async () => {
    const { service, id } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const answer = await service.forTask("t-laptop", LAPTOP).call("Notes", "read_note", read);
    expect(answer.text).toBe("Release checklist: three items left.");
  });

  it("refuses the same task through the home's own channel, naming the pin, before any rule", async () => {
    const { service, id, calls } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const answer = await service.forTask("t-laptop").call("Notes", "read_note", read);
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("Notes is pinned to tasks running on D_Laptop");
    expect(calls).toEqual([]);
  });

  it("refuses a task the home places on another computer, even through that computer's link named by the pin", async () => {
    const { service, id, calls } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const viaRack = await service.forTask("t-rack", RACK).call("Notes", "read_note", read);
    const claimingLaptop = await service.forTask("t-rack", LAPTOP).call("Notes", "read_note", read);
    expect(viaRack.text).toContain("pinned to tasks running on D_Laptop");
    expect(claimingLaptop.text).toContain("pinned to tasks running on D_Laptop");
    expect(calls).toEqual([]);
  });

  it("refuses an unplaced task, whichever channel it uses", async () => {
    const { service, id, calls } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const home = await service.forTask("t-home").call("Notes", "read_note", read);
    const claimed = await service.forTask("t-home", LAPTOP).call("Notes", "read_note", read);
    expect(home.text).toContain("This task does not run on a paired computer.");
    expect(claimed.text).toContain("pinned to tasks running on D_Laptop");
    expect(calls).toEqual([]);
  });

  it("refuses the first mate's own chat", async () => {
    const { service, id, calls } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const answer = await service.call({ kind: "firstmate" }, "Notes", "read_note", read);
    expect(answer.text).toContain("pinned to tasks running on D_Laptop");
    expect(answer.text).toContain("the first mate's own chat");
    expect(calls).toEqual([]);
  });

  it("leaves a pinned connection out of every other task's list, show and ask ahead", async () => {
    const { service, id } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const names = (rows: Record<string, unknown>[]) => rows.map((row) => row.name);
    expect(names(await service.forTask("t-laptop", LAPTOP).list())).toContain("Notes");
    expect(names(await service.forTask("t-laptop").list())).not.toContain("Notes");
    expect(names(await service.forTask("t-rack", RACK).list())).not.toContain("Notes");
    expect(names(await service.forTask("t-rack", RACK).list())).toContain("Work notes");
    const shown = await service.forTask("t-laptop").show("Notes");
    expect(JSON.stringify(shown)).toContain("pinned to tasks running on D_Laptop");
    const ahead = await service
      .forTask("t-laptop")
      .ahead?.([
        { name: "Notes", action: "read_note", input: read, reason: "Read the checklist." },
      ]);
    expect(JSON.stringify(ahead)).toContain("pinned to tasks running on D_Laptop");
  });

  it("leaves an unpinned connection as it was for every caller", async () => {
    const { service } = setup();
    for (const [task, via] of [
      ["t-laptop", LAPTOP],
      ["t-laptop", undefined],
      ["t-home", undefined],
    ] as const) {
      const answer = await service.forTask(task, via).call("Work notes", "read_note", read);
      expect(answer.text).toBe("Release checklist: three items left.");
    }
  });

  it("keeps the pin in use-on.json beside Use on, through a Use on save, and drops it with the connection's pin lifted", () => {
    const { root, service, id } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    service.configure(id("Notes"), { useOn: ["acme-api"] });
    const saved = JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"));
    expect(saved).toEqual({ [id("Notes")]: ["acme-api"], [`pin:${id("Notes")}`]: [LAPTOP] });
    expect(service.view().integrations.find((entry) => entry.name === "Notes")?.onlyOn).toBe(
      LAPTOP,
    );
    service.configure(id("Notes"), { onlyOn: null });
    expect(JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"))).toEqual({
      [id("Notes")]: ["acme-api"],
    });
  });

  it("refuses a pin to a computer that is not paired", () => {
    const { service, id } = setup();
    expect(() => service.configure(id("Notes"), { onlyOn: "dev-unknown" })).toThrow(
      "dev-unknown is not a paired computer that runs work",
    );
  });

  it("tells the first mate which connection is pinned and where", () => {
    const { service, id } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const line = service.rosterLine();
    expect(line).toContain("pinned to D_Laptop");
  });
});

describe("a pin and what was kept before it", () => {
  async function asked(via?: string) {
    const made = setup();
    made.service.setRule(made.id("Notes"), "read_note", false);
    const answer = await made.service
      .forTask("t-laptop", via)
      .call("Notes", "read_note", read, undefined, "Read the checklist.");
    return { ...made, askId: answer.asking as string };
  }

  it("runs a kept ask on the click when it came through the pinned computer's link", async () => {
    const { service, id, askId, calls } = await asked(LAPTOP);
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const sent = await service.sendAsk("t-laptop", askId, "once");
    expect(sent.ok).toBe(true);
    expect(calls).toEqual([JSON.stringify(read)]);
  });

  it("refuses the click on an ask the home's own channel made, though the home places the task on the pinned computer", async () => {
    const { service, id, askId, calls } = await asked();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const sent = await service.sendAsk("t-laptop", askId, "once");
    expect(sent.ok).toBe(false);
    expect(JSON.stringify(sent.outcome)).toContain("pinned to tasks running on D_Laptop");
    expect(calls).toEqual([]);
  });
});

describe("saving a pin from the picker", () => {
  it("leaves project access as it was when the pin is refused", () => {
    const { root, service, id } = setup();
    expect(() =>
      service.configure(id("Notes"), { useOn: ["acme-api"], onlyOn: "dev-unknown" }),
    ).toThrow("not a paired computer");
    expect(() => readFileSync(join(root, "use-on.json"), "utf8")).toThrow();
  });

  it("refuses a computer that no longer runs work, and lifts a pin to one", () => {
    const { service, id } = setup();
    expect(() => service.configure(id("Notes"), { onlyOn: OFFLINE_PHONE })).toThrow(
      "not a paired computer that runs work",
    );
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    expect(() => service.configure(id("Notes"), { onlyOn: null })).not.toThrow();
  });

  it("marks every row that takes Use on as able to pin", () => {
    const { service } = setup();
    expect(service.view().integrations.every((entry) => entry.canPin === true)).toBe(true);
  });
});
