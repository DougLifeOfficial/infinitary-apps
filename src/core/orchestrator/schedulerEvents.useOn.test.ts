import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { IntegrationSettingsStore, IntegrationsService, standInIntegration } from "../integrations";
import { openInMemoryDatabase } from "../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { Scheduler } from "./scheduler";
import { renderWake } from "./wakes";

// INAF-6 part 4, the captain's "Nothing until you choose, as you add it": an Automation
// rule on a connection just added is refused at its save and looks nowhere, through the
// real scheduler and integrations service, until the captain chooses its Use on.

const UNCHOSEN = { "stand-in": ["infinitary:use-on-unchosen"] };

function setup() {
  const root = scratchDir("fm-automation-use-on-");
  const items = join(root, "items.jsonl");
  writeFileSync(items, "");
  const binding = standInIntegration({ dir: root });
  const looked = vi.spyOn(binding, "look");
  const store = new IntegrationSettingsStore(join(root, "integrations"));
  const integrations = new IntegrationsService({ bindings: [binding], store });
  const db = openInMemoryDatabase();
  const inbox = new InboxStore(db);
  let now = Date.UTC(2026, 9, 22, 16, 0);
  const scheduler = new Scheduler({
    store: new ScheduleStore(db),
    notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
    inbox,
    broadcastEvent: () => {},
    now: () => now,
    events: {
      find: (integration, event) => integrations.listenable(integration, event),
      look: (integration, event, cursor) => integrations.look(integration, event, cursor),
    },
  });
  const tick = async () => {
    now += 60_000;
    scheduler.tick(now);
    await scheduler.settled();
  };
  const rule = (project?: string) =>
    scheduler.create(
      { kind: "event", integration: "Stand-in", event: "item_arrived" },
      "Triage these: {{events}}",
      true,
      "Triage new items",
      project,
    );
  return {
    integrations,
    store,
    looked,
    tick,
    rule,
    arrive: (id: string) => appendFileSync(items, `${JSON.stringify({ id, summary: id })}\n`),
    served: () => inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => renderWake(row)),
  };
}

describe("an Automation rule on a connection whose Use on is not chosen yet", () => {
  it("is refused at its save in words that say to choose Use on first", () => {
    const { store, rule } = setup();
    store.writeUseOn(UNCHOSEN);
    expect(() => rule("acme-api")).toThrow(
      "Stand-in was just added and its Use on is not chosen yet",
    );
  });

  it("looks nowhere while unchosen, and delivers what arrived once the captain chooses", async () => {
    const { integrations, store, looked, tick, rule, arrive, served } = setup();
    rule();
    await tick();
    expect(looked).toHaveBeenCalledTimes(1);

    store.writeUseOn(UNCHOSEN);
    arrive("m1");
    await tick();
    expect(looked).toHaveBeenCalledTimes(1);
    expect(served()).toEqual([]);

    integrations.configure("stand-in", { useOn: null });
    await tick();
    expect(looked).toHaveBeenCalledTimes(2);
    expect(served()).toHaveLength(1);
  });
});
