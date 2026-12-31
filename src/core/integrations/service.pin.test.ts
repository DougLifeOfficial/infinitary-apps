import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DELIVERY_WORDS } from "../orchestrator/deliveryWakes";
import { writeAnsweredFacts } from "../orchestrator/integrationAsks";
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
function memoryAsks(): IntegrationAskStore & { kept: Map<string, IntegrationAsk> } {
  const asks = new Map<string, IntegrationAsk>();
  const allowed = new Map<string, IntegrationAllowance[]>();
  return {
    kept: asks,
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
    allow: (taskId, allowance) => {
      allowed.set(taskId, [...(allowed.get(taskId) ?? []), allowance]);
    },
    allowances: (taskId) => allowed.get(taskId) ?? [],
  };
}

// What the place completed before it asked, as Google's partial changes are.
const COMPLETED = "The draft was already created";
// What the place's own text carries that a kept key would hide.
const SENTINEL = "key-9f2c41";

function setup(whileNaming?: () => void, askingBack?: () => void) {
  const calls: string[] = [];
  const receipt: { ran?: string } = { ran: `${COMPLETED} (${SENTINEL}).` };
  const offline = new Set<string>([OFFLINE_PHONE]);
  const removed: string[] = [];
  const asks = memoryAsks();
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
    remove: async (id) => {
      removed.push(id);
    },
    redact: (text) => text.replaceAll(SENTINEL, "[hidden]"),
    // Where a pending approval's wording is read, so a pin saved meanwhile can be observed.
    scopeWords: async () => {
      whileNaming?.();
      return undefined;
    },
    call: async (_id, _action, input) => {
      calls.push(JSON.stringify(input));
      if (askingBack) {
        askingBack();
        return {
          text: "Not run: the place asks first.",
          confirm: {
            message: "Send this to the whole team?",
            options: [{ value: "yes", label: "Yes" }],
            state: "q-1",
            ...(receipt.ran ? { ran: receipt.ran } : {}),
          },
        };
      }
      return { text: "Release checklist: three items left." };
    },
  };
  const root = scratchDir("infinitary-pin-service-");
  const service = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(root),
    asks,
    projectOf: () => "acme-api",
    placement: {
      of: (taskId) => PLACED[taskId] ?? null,
      name: (id) => NAMES[id],
      takesWork: (id) => !offline.has(id),
    },
  });
  const id = (name: string) =>
    service.view().integrations.find((entry) => entry.name === name)?.id as string;
  // Always allowed, so only the pin can stop a call.
  service.setRule(id("Notes"), "read_note", true);
  service.setRule(id("Work notes"), "read_note", true);
  return { root, service, id, calls, asks, offline, removed, receipt };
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

  it("refuses a computer that does not run work", () => {
    const { service, id } = setup();
    expect(() => service.configure(id("Notes"), { onlyOn: OFFLINE_PHONE })).toThrow(
      "not a paired computer that runs work",
    );
  });

  it("lifts a pin whose computer stopped running work, and the file no longer holds it", () => {
    const { root, service, id, offline } = setup();
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    offline.add(LAPTOP);
    expect(() => service.configure(id("Notes"), { onlyOn: LAPTOP })).toThrow("runs work");
    service.configure(id("Notes"), { onlyOn: null });
    expect(JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"))).toEqual({});
    expect(service.view().integrations.find((entry) => entry.name === "Notes")?.onlyOn).toBe(
      undefined,
    );
  });

  it("writes Use on and the pin to the file once", () => {
    const { service, id } = setup();
    const writes = vi.spyOn(IntegrationSettingsStore.prototype, "writeUseOn");
    service.configure(id("Notes"), { useOn: ["acme-api"], onlyOn: LAPTOP });
    expect(writes).toHaveBeenCalledTimes(1);
    writes.mockRestore();
  });

  it("drops the pin when the connection is removed", async () => {
    const { root, service, id, removed } = setup();
    const notes = id("Notes");
    service.configure(notes, { useOn: ["acme-api"], onlyOn: LAPTOP });
    await service.remove(notes);
    expect(removed).toEqual([notes]);
    expect(JSON.parse(readFileSync(join(root, "use-on.json"), "utf8"))).toEqual({});
  });

  it("marks every row that takes Use on as able to pin", () => {
    const { service } = setup();
    expect(service.view().integrations.every((entry) => entry.canPin === true)).toBe(true);
  });
});

describe("a pin and an ask the rule would raise", () => {
  const reason = "Read the checklist.";

  it("keeps no ask and no allowance, and never calls the provider, for the home's own channel", async () => {
    const { service, id, asks, calls } = setup();
    service.setRule(id("Notes"), "read_note", false);
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const answer = await service
      .forTask("t-laptop")
      .call("Notes", "read_note", read, undefined, reason);
    expect(answer.text).toContain("pinned to tasks running on D_Laptop");
    expect(asks.kept.size).toBe(0);
    expect(asks.allowances?.("t-laptop")).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("keeps no ask when a pin is saved while the approval's wording is read", async () => {
    const later: { pin?: () => void } = {};
    const { service, id, asks, calls } = setup(() => later.pin?.());
    service.setRule(id("Notes"), "read_note", false);
    later.pin = () => service.configure(id("Notes"), { onlyOn: LAPTOP });
    const answer = await service
      .forTask("t-laptop")
      .call("Notes", "read_note", read, undefined, reason);
    expect(answer.text).toContain("pinned to tasks running on D_Laptop");
    expect(asks.kept.size).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe("a pin saved while the place is answering", () => {
  it("raises no card for the place's question once the pin refuses the route", async () => {
    const later: { pin?: () => void } = {};
    const { service, id, asks, calls } = setup(undefined, () => later.pin?.());
    later.pin = () => service.configure(id("Notes"), { onlyOn: RACK });
    const answer = await service.forTask("t-laptop", LAPTOP).call("Notes", "read_note", read);
    expect(calls).toHaveLength(1);
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("pinned to tasks running on Dinkcrew");
    expect(answer.text).toContain(COMPLETED);
    expect(answer.text).not.toContain(SENTINEL);
    expect(answer.text.startsWith("Partly run:")).toBe(true);
    expect(answer.confirm).toBeUndefined();
    expect(asks.kept.size).toBe(0);
  });

  it("raises no new card when a click's own call is answered with another question under a pin saved meanwhile", async () => {
    const later: { pin?: () => void } = {};
    let asking = false;
    const { service, id, asks, calls } = setup(undefined, () => asking && later.pin?.());
    service.setRule(id("Notes"), "read_note", false);
    const first = await service
      .forTask("t-laptop", LAPTOP)
      .call("Notes", "read_note", read, undefined, "Read the checklist.");
    later.pin = () => service.configure(id("Notes"), { onlyOn: RACK });
    asking = true;
    const sent = await service.sendAsk("t-laptop", first.asking as string, "once");
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(sent.outcome)).toContain("pinned to tasks running on Dinkcrew");
    expect(sent.outcome).toMatchObject({ kind: "unknown" });
    const heard = DELIVERY_WORDS["write-answered"](
      writeAnsweredFacts(first.asking as string, sent),
      {},
    );
    expect(heard).toContain(COMPLETED);
    expect(heard).not.toContain(SENTINEL);
    expect(heard).not.toMatch(/sent nothing|ask again|call it again/);
    expect(asks.kept.size).toBe(0);
  });

  it("names the earlier receipt, redacted, when a pin stops the click on a question the place asked after doing part of the work", async () => {
    const { service, id, asks } = setup(undefined, () => {});
    // The place does part of the work and asks about the rest: its question is kept with the receipt.
    await service
      .forTask("t-laptop", LAPTOP)
      .call("Notes", "read_note", read, undefined, "Read the checklist.");
    const [question] = [...asks.kept.values()];
    expect(question?.confirm?.ran).toContain(COMPLETED);
    expect(question?.confirm?.ran).not.toContain(SENTINEL);
    service.configure(id("Notes"), { onlyOn: RACK });
    const sent = await service.sendAsk("t-laptop", question?.id as string, "once", "yes");
    expect(sent.outcome).toMatchObject({ kind: "unknown" });
    const heard = DELIVERY_WORDS["write-answered"](
      writeAnsweredFacts(question?.id as string, sent),
      {},
    );
    expect(heard).toContain(COMPLETED);
    expect(heard).not.toContain(SENTINEL);
    expect(heard).toContain("is pinned to tasks running on Dinkcrew");
    expect(heard).not.toMatch(/sent nothing|ask again|call it again/);
  });

  it("keeps the earlier receipt when the place's next question has none and a pin lands during the click's call", async () => {
    const later: { pin?: () => void } = {};
    let landing = false;
    const { service, id, asks, receipt } = setup(undefined, () => landing && later.pin?.());
    await service
      .forTask("t-laptop", LAPTOP)
      .call("Notes", "read_note", read, undefined, "Read the checklist.");
    const [question] = [...asks.kept.values()];
    later.pin = () => service.configure(id("Notes"), { onlyOn: RACK });
    receipt.ran = undefined;
    landing = true;
    const sent = await service.sendAsk("t-laptop", question?.id as string, "once", "yes");
    expect(sent.outcome).toMatchObject({ kind: "unknown" });
    const heard = DELIVERY_WORDS["write-answered"](
      writeAnsweredFacts(question?.id as string, sent),
      {},
    );
    expect(heard).toContain(COMPLETED);
    expect(heard).not.toContain(SENTINEL);
    expect(heard).not.toMatch(/sent nothing|ask again|call it again/);
    expect(asks.kept.size).toBe(0);
  });

  it("redacts a receipt kept before receipts were redacted, beside a new receipt, when a pin stops the continuation", async () => {
    const later: { pin?: () => void } = {};
    let landing = false;
    const { service, id, asks, receipt } = setup(undefined, () => landing && later.pin?.());
    await service
      .forTask("t-laptop", LAPTOP)
      .call("Notes", "read_note", read, undefined, "Read the checklist.");
    const [question] = [...asks.kept.values()];
    // An ask kept by an earlier build holds its receipt as the place gave it.
    if (question?.confirm) question.confirm.ran = `${COMPLETED} (${SENTINEL}).`;
    later.pin = () => service.configure(id("Notes"), { onlyOn: RACK });
    receipt.ran = "The tabs were added (tab-77).";
    landing = true;
    const sent = await service.sendAsk("t-laptop", question?.id as string, "once", "yes");
    expect(sent.outcome).toMatchObject({ kind: "unknown" });
    const heard = DELIVERY_WORDS["write-answered"](
      writeAnsweredFacts(question?.id as string, sent),
      {},
    );
    for (const words of [JSON.stringify(sent.outcome), heard]) {
      expect(words).toContain(COMPLETED);
      expect(words).toContain("The tabs were added");
      expect(words).not.toContain(SENTINEL);
    }
    expect(heard).not.toMatch(/sent nothing|ask again|call it again/);
    expect(asks.kept.size).toBe(0);
  });

  it("keeps no allowance when the click on an ask the home's own channel made chooses Allow for this task", async () => {
    const { service, id, asks } = setup();
    service.setRule(id("Notes"), "read_note", false);
    const homeAsk = await service
      .forTask("t-laptop")
      .call("Notes", "read_note", read, undefined, "Read the checklist.");
    service.configure(id("Notes"), { onlyOn: LAPTOP });
    const sent = await service.sendAsk("t-laptop", homeAsk.asking as string, "task");
    expect(sent.ok).toBe(false);
    expect(asks.allowances?.("t-laptop")).toEqual([]);
  });
});
