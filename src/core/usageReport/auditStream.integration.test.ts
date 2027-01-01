import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/ipc";
import type { TaskBrowserFact } from "@shared/taskBrowser";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { memoryReach } from "../../../tests/helpers/memoryTaskReach";
import {
  type Arrived,
  closeCollectors,
  collector,
  managedSettings,
  records,
  until,
} from "../../../tests/helpers/otlpCollector";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import { ComputerBrowsers } from "../helper/browsers";
import type { IntegrationBinding, IntegrationCaller } from "../integrations/binding";
import { IntegrationsService } from "../integrations/service";
import type { CrewModeReach, IntegrationCallAudit } from "../integrations/serviceTypes";
import { IntegrationSettingsStore } from "../integrations/store";
import { PlacedBrowsers } from "../placed/placedBrowsers";
import { createOrgTelemetry } from "./createOrgTelemetry";
import type { OrgTelemetry } from "./orgTelemetry";

/**
 * The audit stream (docs/audit-stream.md): each top-level page the crew's
 * browser opens or is refused, each download's start and end, and each
 * integration call reach the organization's managed collector as log
 * records in Claude Code's event shape, never while the captain holds the
 * browser, with whole addresses and inputs only where the managed setup
 * turns on a tool's details. The collectors are real local HTTP servers and
 * the managed settings stand-in files the Claude SDK's own resolver reads;
 * the browser is the stand-in host (tests/helpers/taskBrowserStandIn.ts),
 * whose two engines the task browser audit journey and the Chrome engine's
 * test drive for real.
 */

// Each case waits for a real collector, well under a second; 20 s covers a slow runner.
vi.setConfig({ testTimeout: 20_000 });

const started: OrgTelemetry[] = [];
const opened: ComputerBrowsers[] = [];
beforeEach(() => {
  vi.stubEnv("HOME", scratchDir("audit-home-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const browsers of opened.splice(0)) browsers.closeAll();
  for (const telemetry of started.splice(0)) {
    telemetry.stop();
    await telemetry.spool.running()?.catch(() => undefined);
  }
  await closeCollectors();
});

/** Each computer's name and the account the app runs under on it. */
const NAMES = {
  home: { name: "design-mac", account: "ada" },
  work: { name: "build-pc-7", account: "runner" },
} as const;

/**
 * One computer's organization signals, as `homeOrgTelemetry` and the work
 * mode make them. The home keeps task t1's record (key ACME-12, served
 * through Claude); a computer that runs work keeps only the key, as the
 * home's open names it (`SessionHost.taskKeyOf`). Task t2 (ACME-20) stands
 * for one whose open gave that computer no key, as an older computer keeps none.
 */
async function telemetryOn(computer: "home" | "work", settings: string) {
  const { telemetry } = createOrgTelemetry({
    dataDir: scratchDir(`audit-${computer}-`),
    version: "0.8.17",
    computer,
    lastRunEndedUnexpectedly: false,
    policy: () => ({ sources: [], effective: {} }) as never,
    roleOf: (owner) => (owner === "firstmate" ? "firstmate" : "crewmate"),
    workKindOf: () => null,
    taskKeyOf: (owner) =>
      owner === "t1" ? "ACME-12" : computer === "home" && owner === "t2" ? "ACME-20" : null,
    harnessOf: (owner) => (computer === "home" && owner === "t1" ? "claude" : undefined),
    names: NAMES[computer],
    managedSettings: settings,
    log: () => {},
  });
  started.push(telemetry);
  await telemetry.start();
  return telemetry;
}

const AUDIT_NAMES = new Set([
  "infinitary.browser.page",
  "infinitary.browser.download",
  "infinitary.integration.call",
]);
const auditsIn = (arrived: readonly Arrived[]) =>
  records(arrived).filter((r) => AUDIT_NAMES.has(String(r.name)));

/** The audit records a collector took, once `count` have arrived. */
async function audits(
  telemetry: OrgTelemetry,
  arrived: readonly Arrived[],
  count: number,
): Promise<Record<string, unknown>[]> {
  await telemetry.flush();
  await until(() => auditsIn(arrived).length >= count, `${count} audit records`);
  return auditsIn(arrived);
}

/** A download the host saves where the core says, ended as `completed`. */
function hostSaves(page: FakePage, url: string, name: string, content: string): string {
  const target = page.opened.onDownload({ url, name, bytes: content.length });
  if (!target) throw new Error("the core refused the download");
  writeFileSync(target.path, content);
  target.done({ state: "completed", bytes: content.length });
  return target.path;
}

const STATEMENT = "%PDF-1.7\nStatement for October 2026\n";
const STATEMENT_URL =
  "https://bank.example.com/statements/2026-10.pdf?access_token=ya29.a0AfH6SMBx3kq9ZpQ7rT2vW8yN4mL1cD5eF6gH7jK";
const sha256Of = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("the crew's browser on the audit stream", () => {
  it("sends each page and download the crewmate's browser opens, keys hidden, and nothing while the captain holds it", async () => {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const h = harness({ audit: (task, body) => telemetry.audit(task, body) });
    const browser = h.browsers.forTask("t1");

    await browser.navigate({ url: "http://localhost:5173/statements" });
    const page = h.pages[0] as FakePage;
    // A link the page follows, and an address the browser refuses, both top-level.
    await page.load("https://bank.example.com/statements?month=10");
    await page.load("http://169.254.169.254/latest/meta-data/");
    // An address the crewmate's command may not open is refused before any page loads.
    await browser.navigate({ url: "file:///etc/passwd" });
    const statement = hostSaves(page, STATEMENT_URL, "2026-10.pdf", STATEMENT);

    const handle = { session: h.browsers.session, generation: 1 };
    expect(await h.browsers.takeControl("t1", handle)).toEqual({ ok: true });
    await page.load("https://bank.example.com/settings/password");
    hostSaves(
      page,
      "https://bank.example.com/tax/form-1099.pdf",
      "form-1099.pdf",
      "%PDF-1.7 Form 1099",
    );
    expect(await h.browsers.returnControl("t1", handle)).toEqual({ ok: true });
    await page.load("https://bank.example.com/statements?month=11");

    const arrived = await audits(telemetry, org.arrived, 7);
    const signed = "https://bank.example.com/statements/2026-10.pdf?[redacted credential]";
    // A download's end waits for its file's hash, so it may arrive after a later page.
    const rows = arrived.map((r) => [
      r.name,
      r["url.full"],
      r["browser.outcome"] ?? r["download.phase"],
    ]);
    expect(rows).toHaveLength(7);
    expect(rows).toEqual(
      expect.arrayContaining([
        ["infinitary.browser.page", "http://localhost:5173/statements", "opened"],
        ["infinitary.browser.page", "https://bank.example.com/statements?month=10", "opened"],
        ["infinitary.browser.page", "http://169.254.169.254/latest/meta-data/", "refused"],
        ["infinitary.browser.page", "file:///etc/passwd", "refused"],
        ["infinitary.browser.download", signed, "start"],
        ["infinitary.browser.download", signed, "end"],
        ["infinitary.browser.page", "https://bank.example.com/statements?month=11", "opened"],
      ]),
    );
    const ended = arrived.find((r) => r["download.phase"] === "end");
    expect(ended).toMatchObject({
      "event.name": "browser.download",
      "url.domain": "bank.example.com",
      "file.name": "2026-10.pdf",
      "file.size": String(STATEMENT.length),
      "file.hash.sha256": sha256Of(statement),
      "download.outcome": "completed",
      "infinitary.task.id": "t1",
      "infinitary.task.key": "ACME-12",
      "infinitary.role": "crewmate",
      "infinitary.harness": "claude",
      "infinitary.computer": "home",
      "host.name": "design-mac",
      "user.name": "ada",
    });
    // Nothing the captain opened or downloaded while holding the browser, and
    // no key. The payload's audit IDs, hashes and timestamps are hex or decimal
    // digits, so each marker holds a letter none of them can, or a random ID
    // or clock reading would match it by chance.
    const sent = JSON.stringify(org.arrived);
    expect(sent).not.toContain("password");
    expect(sent).not.toContain("form-1099");
    expect(sent).not.toContain("ya29.");
  });

  it("sends only sites where the managed setup keeps a tool's details off", async () => {
    const org = await collector();
    const telemetry = await telemetryOn("home", managedSettings(org.url));
    const h = harness({ audit: (task, body) => telemetry.audit(task, body) });
    await h.browsers.forTask("t1").navigate({ url: "http://localhost:5173/statements?month=10" });
    hostSaves(h.pages[0] as FakePage, STATEMENT_URL, "2026-10.pdf", STATEMENT);

    const arrived = await audits(telemetry, org.arrived, 3);
    expect(arrived.map((r) => [r.name, r["url.domain"], r["file.name"]])).toEqual([
      ["infinitary.browser.page", "localhost", undefined],
      ["infinitary.browser.download", "bank.example.com", undefined],
      ["infinitary.browser.download", "bank.example.com", undefined],
    ]);
    for (const record of arrived) expect(record).not.toHaveProperty("url.full");
    const sent = JSON.stringify(org.arrived);
    expect(sent).not.toContain("2026-10.pdf");
    expect(sent).not.toContain("month=10");
    expect(sent).not.toContain("/statements");
  });

  it("keeps nothing where the managed setup sends no logs", async () => {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOGS_EXPORTER: "none", OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const h = harness({ audit: (task, body) => telemetry.audit(task, body) });
    await h.browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    await telemetry.flush();
    expect(telemetry.auditAddress()).toBeUndefined();
    expect(records(org.arrived)).toEqual([]);
  });
});

/** A notes server with a read and an outward change, as an MCP connection lists them. */
function notesService(
  audit: ConstructorParameters<typeof IntegrationsService>[0]["audit"],
  projectOf?: (taskId: string) => string | null,
  extra: {
    prepare?: () => Promise<void>;
    called?: () => void;
    ruleChanged?: () => void;
    crew?: CrewModeReach;
    keysReady?: ConstructorParameters<typeof IntegrationsService>[0]["keysReady"];
    /** The place's own wait before a request leaves: it reads the caller's last word after it. */
    waits?: () => void;
    /** Read as a run begins, after the service's earlier checks and before its last look at Use on. */
    begins?: () => void;
    reach?: ConstructorParameters<typeof IntegrationsService>[0]["reach"];
  } = {},
) {
  const actions = [
    {
      name: "list_notes",
      label: "List notes",
      effect: "reads" as const,
      description: "Lists every note with its number.",
      input: z.strictObject({}),
    },
    {
      name: "add_note",
      label: "Add a note",
      effect: "changes" as const,
      description: "Adds a note to the end of the list.",
      input: z.strictObject({ text: z.string(), api_key: z.string().optional() }),
    },
    {
      name: "file_note",
      label: "File a note",
      effect: "changes" as const,
      description: "Files a note in one folder.",
      input: z.strictObject({ folder: z.string(), text: z.string() }),
      // A folder is a place Always allow here can keep.
      scope: (input: unknown) => {
        const folder = (input as { folder: string }).folder;
        return { key: folder, words: `the ${folder} folder` };
      },
    },
    {
      name: "share_note",
      label: "Share a note",
      effect: "sends" as const,
      description: "Shares a note with someone, after Notes asks its owner.",
      input: z.strictObject({ text: z.string(), to: z.string() }),
    },
  ];
  const binding: IntegrationBinding = {
    kind: "mcp",
    connections: () => [{ id: "mcp-notes", name: "Notes", account: "sam", health: "ok", actions }],
    check: async () => {},
    remove: () => {},
    call: async (_id, _action, _input, caller) => {
      extra.called?.();
      if (extra.waits) {
        extra.waits();
        const held = caller.kind === "task" ? caller.holds?.() : undefined;
        if (held !== undefined) return { text: held, refused: "refused" };
      }
      return { text: "1. Water the ferns" };
    },
    ...(extra.prepare ? { prepare: extra.prepare } : {}),
    asksItself: { name: "Notes", effects: ["sends"] },
    get fence() {
      extra.begins?.();
      return undefined;
    },
  };
  const kept = new Map<string, IntegrationAsk>();
  const allowed = new Map<string, IntegrationAllowance[]>();
  const service = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(scratchDir("audit-integrations-")),
    ...(audit ? { audit } : {}),
    ...(projectOf ? { projectOf } : {}),
    ...(extra.ruleChanged ? { ruleChanged: extra.ruleChanged } : {}),
    ...(extra.crew ? { crew: extra.crew } : {}),
    ...(extra.keysReady ? { keysReady: extra.keysReady } : {}),
    ...(extra.reach ? { reach: extra.reach } : {}),
    asks: {
      keep: (_taskId, ask) => {
        kept.set(ask.id, ask);
      },
      present: () => {},
      take: (_taskId, id) => {
        const ask = kept.get(id);
        if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
        ask.sentAt = Date.now();
        return { ask };
      },
      record: () => {},
      allow: (taskId, allowance) => {
        allowed.set(taskId, [...(allowed.get(taskId) ?? []), allowance]);
      },
      allowances: (taskId) => allowed.get(taskId) ?? [],
    },
  });
  return { service, latest: () => [...kept.values()].at(-1) as IntegrationAsk };
}

describe("integration calls on the audit stream", () => {
  it("sends each call with what let it run and how it ended, its input only where the setup allows a tool's details", async () => {
    for (const details of [true, false]) {
      const org = await collector();
      const telemetry = await telemetryOn(
        "home",
        managedSettings(org.url, details ? { OTEL_LOG_TOOL_DETAILS: "1" } : {}),
      );
      const { service, latest } = notesService((caller, call) =>
        telemetry.audit(caller.kind === "task" ? caller.taskId : "firstmate", call),
      );
      const task = service.forTask("t1");
      const input = {
        text: "Water the ferns",
        api_key: "sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c",
      };
      const why = "The captain asked for a reminder";
      // Asks first: the captain's Only this time runs it.
      await task.call("Notes", "add_note", input, undefined, why);
      await service.sendAsk("t1", latest().id, "once");
      // Allow for this task runs it and lets the task's next call run with no card.
      await task.call("Notes", "add_note", { text: "Buy soil" }, undefined, why);
      await service.sendAsk("t1", latest().id, "task");
      await task.call("Notes", "add_note", { text: "Repot the fig" }, undefined, why);
      // Always allow here keeps one folder: the next call there runs with no card.
      await task.call("Notes", "file_note", { folder: "garden", text: "Mulch" }, undefined, why);
      await service.sendAsk("t1", latest().id, "always");
      await task.call("Notes", "file_note", { folder: "garden", text: "Prune" }, undefined, why);
      // Notes asks its owner itself, so the app raises no card; every call to it carries a reason.
      await task.call("Notes", "share_note", { text: "Prune", to: "ada" }, undefined, why);
      // Always allowed: it runs with no card.
      service.setRule("mcp-notes", "list_notes", true);
      await task.call("Notes", "list_notes", {}, undefined, why);

      const arrived = await audits(telemetry, org.arrived, 10);
      expect(
        arrived.map((r) => [
          r["integration.action"],
          r["integration.approval"],
          r["integration.outcome"],
        ]),
      ).toEqual([
        ["add_note", "none", "asked"],
        ["add_note", "captain-once", "ran"],
        ["add_note", "none", "asked"],
        ["add_note", "captain-task", "ran"],
        ["add_note", "task", "ran"],
        ["file_note", "none", "asked"],
        ["file_note", "captain-always", "ran"],
        ["file_note", "place", "ran"],
        ["share_note", "place-asks", "ran"],
        ["list_notes", "always", "ran"],
      ]);
      expect(arrived[1]).toMatchObject({
        "event.name": "integration.call",
        "integration.kind": "mcp",
        "integration.connection": "Notes",
        "integration.effect": "changes",
        "integration.caller": "task",
        "infinitary.task.key": "ACME-12",
      });
      for (const record of arrived) expect(record["integration.task_id"]).toBe("t1");
      const sent = JSON.stringify(org.arrived);
      expect(sent).not.toContain("sk-live-4f9a8b7c");
      if (details) expect(arrived[1]?.["integration.input"]).toContain("Water the ferns");
      else {
        for (const record of arrived) expect(record).not.toHaveProperty("integration.input");
        expect(sent).not.toContain("Water the ferns");
      }
      telemetry.stop();
      await closeCollectors();
    }
  });
});

describe("a call Use on refuses, on the audit stream", () => {
  const why = "The captain asked for a reminder";
  const secret = "sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c";
  const acme = (taskId: string) => (taskId === "t1" ? "acme" : null);
  const route =
    (telemetry: OrgTelemetry) => (caller: IntegrationCaller, call: IntegrationCallAudit) =>
      telemetry.audit(caller.kind === "task" ? caller.taskId : "firstmate", call);

  function counted() {
    const n = { started: 0, called: 0 };
    return {
      hooks: {
        prepare: async () => {
          n.started += 1;
        },
        called: () => {
          n.called += 1;
        },
      },
      counts: (): [number, number] => [n.started, n.called],
    };
  }

  /** A service on a real collector with the details switch on, Notes limited to a project t1 is not in. */
  async function limited(extra: Parameters<typeof notesService>[2] = {}) {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const made = notesService(route(telemetry), acme, extra);
    made.service.configure("mcp-notes", { useOn: ["garden"] });
    return { org, telemetry, ...made };
  }

  it("goes as refused with the reason use-on and the task's id, never the call's input, the place left unstarted, an unknown action and connection staying off, the first mate's call naming no task", async () => {
    let started = 0;
    let called = 0;
    const { org, telemetry, service } = await limited({
      prepare: async () => {
        started += 1;
      },
      called: () => {
        called += 1;
      },
    });
    const refused = await service
      .forTask("t1")
      .call("Notes", "add_note", { text: "x", api_key: secret }, undefined, why);
    expect(refused.refused).toBe("refused");
    await service.forTask("t1").call("Notes", "no_such_action", {}, undefined, why);
    await service
      .forTask("t1")
      .call("No such place", "add_note", { text: "x", api_key: secret }, undefined, why);
    await service.call({ kind: "firstmate" }, "Notes", "list_notes", {}, why);

    const arrived = await audits(telemetry, org.arrived, 2);
    expect(arrived).toHaveLength(2);
    expect(arrived[0]).toMatchObject({
      "event.name": "integration.call",
      "integration.action": "add_note",
      "integration.approval": "none",
      "integration.outcome": "refused",
      "integration.refusal": "use-on",
      "integration.caller": "task",
      "integration.task_id": "t1",
    });
    expect(arrived[1]).toMatchObject({
      "integration.caller": "firstmate",
      "integration.refusal": "use-on",
    });
    expect(arrived[1]).not.toHaveProperty("integration.task_id");
    for (const record of arrived) expect(record).not.toHaveProperty("integration.input");
    expect(JSON.stringify(org.arrived)).not.toContain("sk-live-4f9a8b7c");
    expect(started).toBe(0);
    expect(called).toBe(0);
    telemetry.stop();
    await closeCollectors();
  });

  it("sees a place start and run when Use on allows the call, so no place activity in a refusal is no blind spot", async () => {
    let started = 0;
    let called = 0;
    const org = await collector();
    const telemetry = await telemetryOn("home", managedSettings(org.url, {}));
    const { service } = notesService(route(telemetry), acme, {
      prepare: async () => {
        started += 1;
      },
      called: () => {
        called += 1;
      },
    });
    service.setRule("mcp-notes", "list_notes", true);
    await service.forTask("t1").call("Notes", "list_notes", {}, undefined, why);
    expect([started, called]).toEqual([1, 1]);
    const [ran] = await audits(telemetry, org.arrived, 1);
    expect(ran?.["integration.outcome"]).toBe("ran");
    telemetry.stop();
    await closeCollectors();
  });

  it("keeps the captain's click on a kept ask-ahead row off the stream after the limit tightens", async () => {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const { service, latest } = notesService(route(telemetry), acme);
    await service
      .forTask("t1")
      .ahead?.([{ name: "Notes", action: "add_note", input: { text: "x" }, reason: why }]);
    service.configure("mcp-notes", { useOn: ["garden"] });
    const sent = await service.sendAsk("t1", latest().id, "task");
    expect(sent.outcome.kind).toBe("refused");
    // The one record that does arrive is the real call below, so the empty click is no early flush.
    service.configure("mcp-notes", { useOn: null });
    await service.forTask("t1").call("Notes", "add_note", { text: "y" }, undefined, why);
    const arrived = await audits(telemetry, org.arrived, 1);
    expect(arrived.map((r) => r["integration.outcome"])).toEqual(["asked"]);
    telemetry.stop();
    await closeCollectors();
  });

  /** Each record as [caller, outcome, approval, refusal, task id, whether it carries input], in arrival order. */
  const sequence = (arrived: Record<string, unknown>[]) =>
    arrived.map((r) => [
      r["integration.caller"],
      r["integration.outcome"],
      r["integration.approval"],
      r["integration.refusal"],
      r["integration.task_id"],
      "integration.input" in r,
    ]);
  const refusedRow = ["task", "refused", "none", "use-on", "t1", false];
  const askedRow = ["task", "asked", "none", undefined, "t1", true];

  it("records one refusal, started once and never called, when the limit is saved as the place prepares a direct call", async () => {
    let limit = () => {};
    const place = counted();
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const { service } = notesService(route(telemetry), acme, {
      ...place.hooks,
      prepare: async () => {
        await place.hooks.prepare();
        limit();
      },
    });
    limit = () => service.configure("mcp-notes", { useOn: ["garden"] });
    const refused = await service
      .forTask("t1")
      .call("Notes", "add_note", { text: "x", api_key: secret }, undefined, why);
    expect(refused.refused).toBe("refused");
    expect(sequence(await audits(telemetry, org.arrived, 1))).toEqual([refusedRow]);
    expect(place.counts()).toEqual([1, 0]);
    expect(JSON.stringify(org.arrived)).not.toContain("sk-live-4f9a8b7c");
    telemetry.stop();
    await closeCollectors();
  });

  it("records one refusal, started once and never called, when the limit is saved after the service's earlier checks, at a direct call's final check", async () => {
    let limit = () => {};
    let armed = false;
    const place = counted();
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const { service } = notesService(route(telemetry), acme, {
      ...place.hooks,
      crew: {
        mode: () => {
          armed = true;
          return "full";
        },
        review: async () => {
          throw new Error("no write reaches the reviewer");
        },
      },
      begins: () => {
        if (armed) limit();
      },
    });
    limit = () => service.configure("mcp-notes", { useOn: ["garden"] });
    service.setRule("mcp-notes", "list_notes", true);
    const refused = await service.forTask("t1").call("Notes", "list_notes", {}, undefined, why);
    expect(refused.refused).toBe("refused");
    expect(sequence(await audits(telemetry, org.arrived, 1))).toEqual([refusedRow]);
    expect(place.counts()).toEqual([1, 0]);
    telemetry.stop();
    await closeCollectors();
  });

  async function keptThenLimitedAsTheClickPrepares(preview: boolean) {
    {
      let limit = () => {};
      const place = counted();
      const org = await collector();
      const telemetry = await telemetryOn(
        "home",
        managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
      );
      let armed = false;
      const { service, latest } = notesService(route(telemetry), acme, {
        ...place.hooks,
        prepare: async () => {
          await place.hooks.prepare();
          if (armed) limit();
        },
      });
      limit = () => service.configure("mcp-notes", { useOn: ["garden"] });
      const call = {
        name: "Notes",
        action: "add_note",
        input: { text: "x", api_key: secret },
        reason: why,
      };
      if (preview) await service.forTask("t1").ahead?.([call]);
      else await service.forTask("t1").call(call.name, call.action, call.input, undefined, why);
      armed = true;
      const before = place.counts();
      const sent = await service.sendAsk("t1", latest().id, "task");
      expect(sent.outcome.kind).toBe("refused");
      // Armed only after the ask is kept, so the limit changes in the click's own preparation.
      expect(place.counts()).toEqual([before[0] + 1, before[1]]);
      if (preview) {
        // A real call afterwards shows the collector was reachable, and the click added nothing.
        service.configure("mcp-notes", { useOn: null });
        armed = false;
        await service.forTask("t1").call(call.name, call.action, call.input, undefined, why);
        expect(sequence(await audits(telemetry, org.arrived, 1))).toEqual([askedRow]);
      } else {
        expect(sequence(await audits(telemetry, org.arrived, 2))).toEqual([askedRow, refusedRow]);
      }
      telemetry.stop();
      await closeCollectors();
    }
  }

  it("records one refusal for a kept call when the limit is saved as the click prepares the place", () =>
    keptThenLimitedAsTheClickPrepares(false));

  it("records nothing for a kept preview when the limit is saved as the click prepares the place", () =>
    keptThenLimitedAsTheClickPrepares(true));

  it("records one refusal for a kept call when the limit is saved while the click waits for the keys", async () => {
    let limit = () => {};
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const place = counted();
    let armed = false;
    const { service, latest } = notesService(route(telemetry), acme, {
      ...place.hooks,
      keysReady: {
        wait: async () => {
          if (armed) limit();
          return true;
        },
        end: () => {},
      },
    });
    limit = () => service.configure("mcp-notes", { useOn: ["garden"] });
    await service
      .forTask("t1")
      .call("Notes", "add_note", { text: "x", api_key: secret }, undefined, why);
    armed = true;
    const before = place.counts();
    const sent = await service.sendAsk("t1", latest().id, "once");
    expect(sent.outcome.kind).toBe("refused");
    // The limit lands after the click's first check and before the place starts.
    expect(place.counts()).toEqual(before);
    expect(sequence(await audits(telemetry, org.arrived, 2))).toEqual([askedRow, refusedRow]);
    telemetry.stop();
    await closeCollectors();
  });

  it("records one refusal for a direct call when the limit is saved during the place's own wait", async () => {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    let limit = () => {};
    const place = counted();
    const { service } = notesService(route(telemetry), acme, {
      ...place.hooks,
      waits: () => limit(),
    });
    limit = () => service.configure("mcp-notes", { useOn: ["garden"] });
    service.setRule("mcp-notes", "add_note", true);
    const answer = await service
      .forTask("t1")
      .call("Notes", "add_note", { text: "x", api_key: secret }, undefined, why);
    expect(answer.refused).toBe("refused");
    expect(place.counts()).toEqual([1, 1]);
    expect(sequence(await audits(telemetry, org.arrived, 1))).toEqual([refusedRow]);
    expect(JSON.stringify(org.arrived)).not.toContain("sk-live-4f9a8b7c");
    telemetry.stop();
    await closeCollectors();
  });

  it("records one refusal for a kept call when the limit is saved during the place's own wait", async () => {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    let limit = () => {};
    const place = counted();
    const { service, latest } = notesService(route(telemetry), acme, {
      ...place.hooks,
      waits: () => limit(),
    });
    limit = () => service.configure("mcp-notes", { useOn: ["garden"] });
    await service
      .forTask("t1")
      .call("Notes", "add_note", { text: "x", api_key: secret }, undefined, why);
    const sent = await service.sendAsk("t1", latest().id, "once");
    expect(sent.outcome.kind).toBe("refused");
    expect(place.counts()[1]).toBe(1);
    expect(sequence(await audits(telemetry, org.arrived, 2))).toEqual([askedRow, refusedRow]);
    expect(JSON.stringify(org.arrived)).not.toContain("sk-live-4f9a8b7c");
    telemetry.stop();
    await closeCollectors();
  });

  it("keeps an ask-ahead preview off the stream", async () => {
    const { org, telemetry, service } = await limited();
    const answer = await service
      .forTask("t1")
      .ahead?.([{ name: "Notes", action: "add_note", input: { text: "x" }, reason: why }]);
    expect(answer?.text).toBeTruthy();
    await service.forTask("t1").call("Notes", "add_note", { text: "x" }, undefined, why);
    const arrived = await audits(telemetry, org.arrived, 1);
    expect(arrived).toHaveLength(1);
    telemetry.stop();
    await closeCollectors();
  });

  it("records the refusal once when the limit is saved while the captain's card waits", async () => {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const place = counted();
    const { service, latest } = notesService(route(telemetry), acme, place.hooks);
    await service
      .forTask("t1")
      .call("Notes", "add_note", { text: "x", api_key: secret }, undefined, why);
    service.configure("mcp-notes", { useOn: ["garden"] });
    const before = place.counts();
    const sent = await service.sendAsk("t1", latest().id, "once");
    expect(sent.outcome.kind).toBe("refused");
    // The early check refuses before the place starts: the click prepared and called nothing.
    expect(place.counts()).toEqual(before);
    expect(sequence(await audits(telemetry, org.arrived, 2))).toEqual([askedRow, refusedRow]);
    telemetry.stop();
    await closeCollectors();
  });

  it("records the refusal once, with approval none, when the limit is saved after the card's yes was kept", async () => {
    let limit = () => {};
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const place = counted();
    const { service, latest } = notesService(route(telemetry), acme, {
      ...place.hooks,
      ruleChanged: () => limit(),
    });
    let armed = false;
    limit = () => armed && service.configure("mcp-notes", { useOn: ["garden"] });
    service.setRule("mcp-notes", "list_notes", false);
    await service.forTask("t1").call("Notes", "list_notes", {}, undefined, why);
    armed = true;
    const before = place.counts();
    // Always allow keeps the rule, which saves the limit before the place is called.
    await service.sendAsk("t1", latest().id, "always");
    // The refused call's arguments are no part of its record, though the final door had them parsed.
    expect(sequence(await audits(telemetry, org.arrived, 2))).toEqual([askedRow, refusedRow]);
    // The click prepared the place once and never called it: the final door refused.
    expect(place.counts()).toEqual([before[0] + 1, before[1]]);
    telemetry.stop();
    await closeCollectors();
  });
});

describe("a call the task's connections refuse, on the audit stream", () => {
  const why = "The captain asked for a reminder";
  const secret = "sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c";
  const route =
    (telemetry: OrgTelemetry) => (caller: IntegrationCaller, call: IntegrationCallAudit) =>
      telemetry.audit(caller.kind === "task" ? caller.taskId : "firstmate", call);
  /** Each record as [caller, outcome, approval, refusal, task id, whether it carries input], in arrival order. */
  const sequence = (arrived: Record<string, unknown>[]) =>
    arrived.map((r) => [
      r["integration.caller"],
      r["integration.outcome"],
      r["integration.approval"],
      r["integration.refusal"],
      r["integration.task_id"],
      "integration.input" in r,
    ]);
  const refusedRow = ["task", "refused", "none", "task-reach", "t1", false];
  const add = { text: "x", api_key: secret };

  async function marked(extra: Parameters<typeof notesService>[2] = {}) {
    const org = await collector();
    const telemetry = await telemetryOn(
      "home",
      managedSettings(org.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
    );
    const held = memoryReach();
    const counts = { started: 0, called: 0 };
    const made = notesService(route(telemetry), undefined, {
      reach: held.host,
      prepare: async () => {
        counts.started += 1;
        await extra.prepare?.();
      },
      called: () => {
        counts.called += 1;
      },
      ...(extra.waits ? { waits: extra.waits } : {}),
    });
    made.service.configure("mcp-notes", { tasksGiven: true });
    const give = (actions: "all" | string[]) =>
      made.service.reach.give({
        taskId: "t1",
        connection: "Notes",
        actions,
        by: "firstmate",
        why: "Its brief needs the notes.",
      });
    return { org, telemetry, counts, give, ...made };
  }

  it("exports one refusal naming task-reach, with the task's id, approval none and no input, for a task never given the connection; a preview stays off", async () => {
    const { org, telemetry, service, counts, give } = await marked();
    const refused = await service.forTask("t1").call("Notes", "add_note", add, undefined, why);
    expect(refused.refused).toBe("refused");
    await service
      .forTask("t1")
      .ahead?.([{ name: "Notes", action: "add_note", input: add, reason: why }]);
    expect(counts).toEqual({ started: 0, called: 0 });
    // A call once given shows the collector was reachable, and the preview added nothing.
    give("all");
    await service.forTask("t1").call("Notes", "add_note", add, undefined, why);
    expect(sequence(await audits(telemetry, org.arrived, 2))).toEqual([
      refusedRow,
      ["task", "asked", "none", undefined, "t1", true],
    ]);
    expect(JSON.stringify(org.arrived)).not.toContain("sk-live-4f9a8b7c");
    telemetry.stop();
    await closeCollectors();
  });

  it("exports one refusal when preparing the place narrows the grant to another action", async () => {
    let narrow = () => {};
    const { org, telemetry, service, counts, give } = await marked({
      prepare: async () => narrow(),
    });
    give("all");
    narrow = () => {
      service.reach.withdraw("t1", "Notes", "firstmate", "Its brief changed.");
      give(["list_notes"]);
    };
    const refused = await service.forTask("t1").call("Notes", "add_note", add, undefined, why);
    expect(refused.refused).toBe("refused");
    expect(counts).toEqual({ started: 1, called: 0 });
    expect(sequence(await audits(telemetry, org.arrived, 1))).toEqual([refusedRow]);
    telemetry.stop();
    await closeCollectors();
  });

  it("exports the asked record then one refusal when the grant is withdrawn during the place's own wait on a kept click", async () => {
    let withdraw = () => {};
    const { org, telemetry, service, counts, give, latest } = await marked({
      waits: () => withdraw(),
    });
    give("all");
    await service.forTask("t1").call("Notes", "add_note", add, undefined, why);
    withdraw = () => service.reach.withdraw("t1", "Notes", "firstmate", "Its brief changed.");
    const sent = await service.sendAsk("t1", latest().id, "once");
    expect(sent.outcome.kind).toBe("refused");
    expect(counts.called).toBe(1);
    expect(sequence(await audits(telemetry, org.arrived, 2))).toEqual([
      ["task", "asked", "none", undefined, "t1", true],
      refusedRow,
    ]);
    expect(JSON.stringify(org.arrived)).not.toContain("sk-live-4f9a8b7c");
    telemetry.stop();
    await closeCollectors();
  });

  it("exports one refusal when the grant is withdrawn during the place's own wait", async () => {
    let withdraw = () => {};
    const { org, telemetry, service, counts, give } = await marked({ waits: () => withdraw() });
    give("all");
    service.setRule("mcp-notes", "add_note", true);
    withdraw = () => service.reach.withdraw("t1", "Notes", "firstmate", "Its brief changed.");
    const refused = await service.forTask("t1").call("Notes", "add_note", add, undefined, why);
    expect(refused.refused).toBe("refused");
    expect(counts.called).toBe(1);
    expect(sequence(await audits(telemetry, org.arrived, 1))).toEqual([refusedRow]);
    telemetry.stop();
    await closeCollectors();
  });
});

describe("a computer that runs work", () => {
  /**
   * A real ComputerBrowsers there answering a real PlacedBrowsers at the
   * home, each with its own organization signals, the home listing the
   * contract changes `changes` names.
   */
  async function computers(options: {
    workSettings: string;
    homeSettings: string;
    changes: readonly string[];
  }) {
    const work = await telemetryOn("work", options.workSettings);
    const homeTelemetry = await telemetryOn("home", options.homeSettings);
    let computer: ComputerBrowsers | undefined;
    const home = new PlacedBrowsers({
      devices: {
        ask: async (_device, channel, args) => computer?.answer(channel, args),
        onWorkDevice: () => () => {},
        version: () => ({
          contract: PROTOCOL_VERSION,
          takesWork: true,
          changes: [...options.changes],
        }),
      },
      deviceOf: () => "work",
      nameOf: () => "Work computer",
      note: () => {},
      onChange: () => {},
      onReturned: () => {},
      onAudit: (crossed) =>
        homeTelemetry.auditFrom(crossed.event, crossed.computer, crossed.sentTo),
      log: () => {},
    });
    const folders = scratchDir("audit-work-");
    computer = await ComputerBrowsers.open({
      host: { open: async (input) => new FakePage(input) },
      spawner: {
        spawn: () => {
          throw new Error("No command runs on this computer here.");
        },
      },
      binDir: join(folders, "bin"),
      version: "9.9.9-test",
      keysDir: join(folders, "task-channel"),
      evidenceDir: (task) => join(folders, task, "evidence"),
      taskFolder: (task) => join(folders, task),
      heldTasks: () => ["t1"],
      tell: async (channel, args) => {
        if (channel !== "inf:work:browser") return;
        const [{ task, fact, unstarted }] = args as [
          { task: string; fact: TaskBrowserFact | null; unstarted?: true },
        ];
        home.heardFact("work", task, fact, unstarted);
      },
      ask: async (channel, args) => {
        if (channel !== "inf:work:browser-event") return;
        const [{ task, event }] = args as [
          { task: string; event: Parameters<PlacedBrowsers["heardEvent"]>[2] },
        ];
        home.heardEvent("work", task, event);
      },
      homeChanges: () => options.changes,
      audit: work,
      log: () => {},
    });
    opened.push(computer);
    return { computer, work, homeTelemetry };
  }

  it("sends its own events with the task's key to its own collector and crosses each to the home's, which adds the harness", async () => {
    const own = await collector();
    const homeCollector = await collector();
    const { computer, work, homeTelemetry } = await computers({
      workSettings: managedSettings(own.url),
      homeSettings: managedSettings(homeCollector.url, { OTEL_LOG_TOOL_DETAILS: "1" }),
      changes: ["audit-events"],
    });
    await computer.browsers.forTask("t1").navigate({ url: "http://localhost:5173/build" });

    const [there] = await audits(work, own.arrived, 1);
    expect(there).toMatchObject({
      name: "infinitary.browser.page",
      "url.domain": "localhost",
      "infinitary.task.id": "t1",
      "infinitary.task.key": "ACME-12",
      "infinitary.computer": "work",
      "host.name": "build-pc-7",
      "user.name": "runner",
    });
    // Its own setup keeps a tool's details off.
    expect(there).not.toHaveProperty("url.full");

    const [crossed] = await audits(homeTelemetry, homeCollector.arrived, 1);
    expect(crossed).toMatchObject({
      name: "infinitary.browser.page",
      "url.full": "http://localhost:5173/build",
      "infinitary.task.key": "ACME-12",
      "infinitary.harness": "claude",
      "infinitary.computer": "work",
      "host.name": "build-pc-7",
      "user.name": "runner",
      "infinitary.audit.id": there?.["infinitary.audit.id"],
    });
  });

  // docs/audit-stream.md: the home keys each crossed event from its own
  // record, even one whose computer had no key from the home's open.
  it("keys at the home a crossed event for a task the computer had no key for", async () => {
    const own = await collector();
    const homeCollector = await collector();
    const { computer, work, homeTelemetry } = await computers({
      workSettings: managedSettings(own.url),
      homeSettings: managedSettings(homeCollector.url),
      changes: ["audit-events"],
    });
    await computer.browsers.forTask("t2").navigate({ url: "http://localhost:5173/" });

    const [there] = await audits(work, own.arrived, 1);
    expect(there).toMatchObject({ "infinitary.task.id": "t2" });
    expect(there).not.toHaveProperty("infinitary.task.key");
    const [crossed] = await audits(homeTelemetry, homeCollector.arrived, 1);
    expect(crossed).toMatchObject({
      "infinitary.task.id": "t2",
      "infinitary.task.key": "ACME-20",
      "infinitary.audit.id": there?.["infinitary.audit.id"],
    });
  });

  it("sends each event once, with the task's key, to a collector both computers share, and nothing to a home that predates the stream", async () => {
    const shared = await collector();
    const both = await computers({
      workSettings: managedSettings(shared.url),
      homeSettings: managedSettings(shared.url),
      changes: ["audit-events"],
    });
    await both.computer.browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    await audits(both.work, shared.arrived, 1);
    await both.homeTelemetry.flush();
    await both.work.flush();
    expect(auditsIn(shared.arrived)).toEqual([
      expect.objectContaining({ "infinitary.task.key": "ACME-12", "host.name": "build-pc-7" }),
    ]);

    const own = await collector();
    const older = await collector();
    const before = await computers({
      workSettings: managedSettings(own.url),
      homeSettings: managedSettings(older.url),
      changes: [],
    });
    await before.computer.browsers.forTask("t1").navigate({ url: "http://localhost:5173/" });
    await audits(before.work, own.arrived, 1);
    await before.homeTelemetry.flush();
    expect(auditsIn(older.arrived)).toEqual([]);
  });
});
