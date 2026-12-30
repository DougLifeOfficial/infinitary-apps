import { describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { openInMemoryDatabase } from "../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { Scheduler } from "./scheduler";
import type { EventLook, ListenedEvent } from "./schedulerEvents";

/**
 * A connection pinned to one computer answers a task only through that
 * computer's work link (INAF-6's approved plan, part 5; docs/integrations.md,
 * "Use on"), and an Automation rule reads events as no task. A look already
 * under way when the pin is saved must not deliver, screen or advance, and
 * Turn on and Resume must not arm a listener the pin refuses.
 */

const SPEC = { kind: "event", integration: "notes", event: "note_added" } as const;
const ARRIVED: EventLook = {
  cursor: "c2",
  items: [{ id: "n-2", summary: "Release checklist: three items left." }],
};

function setup(cheap = false) {
  const db = openInMemoryDatabase();
  const inbox = new InboxStore(db);
  let pinnedTo: string | undefined;
  let now = Date.UTC(2026, 11, 29, 16, 0);
  const looks: Array<ReturnType<typeof deferred<EventLook>>> = [];
  const listened = (): ListenedEvent => ({
    integration: "notes",
    connection: "conn-1",
    name: "Notes",
    event: "note_added",
    label: "A note was added",
    every: 1,
    ...(pinnedTo ? { pinnedTo } : {}),
  });
  let finds = 0;
  const screened: string[] = [];
  const screening = deferred<void>();
  const store = new ScheduleStore(db);
  const scheduler = new Scheduler({
    store,
    notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
    inbox,
    broadcastEvent: () => {},
    now: () => now,
    events: {
      find: () => {
        finds++;
        return cheap ? { ...listened(), pinnedTo: undefined } : listened();
      },
      ...(cheap ? { pinned: () => pinnedTo !== undefined } : {}),
      look: (_integration, _event, cursor) => {
        if (cursor === null) return Promise.resolve({ cursor: "c1", items: [] });
        const next = deferred<EventLook>();
        looks.push(next);
        return next.promise;
      },
    },
    screen: async (_question, items) => {
      screened.push(...items.map((item) => item.id));
      await screening.promise;
      return [...items];
    },
  });
  const tick = () => {
    now += 60_000;
    scheduler.tick(now);
  };
  return {
    scheduler,
    store,
    inbox,
    looks,
    finds: () => finds,
    screened,
    screening,
    tick,
    pin: () => {
      pinnedTo = "D_Laptop";
    },
    unpin: () => {
      pinnedTo = undefined;
    },
  };
}

describe("a look already under way when a pin is saved", () => {
  it("delivers nothing and keeps its cursor once the poll returns", async () => {
    const { scheduler, store, inbox, looks, tick, pin } = setup();
    const rule = scheduler.create(SPEC, "Triage: {{events}}", true, "Triage notes");
    tick();
    await scheduler.settled();
    tick();
    await expect.poll(() => looks.length).toBe(1);
    pin();
    looks[0]?.resolve(ARRIVED);
    await scheduler.settled();
    expect(inbox.allFor(FIRSTMATE_RECIPIENT)).toEqual([]);
    expect(store.get(rule.id)?.cursor).toBe("c1");
  });

  it("delivers nothing when the pin lands while the event screen runs", async () => {
    const { scheduler, store, inbox, looks, screened, screening, tick, pin } = setup();
    const rule = scheduler.create(
      { ...SPEC, waitsFor: "a note about the release" },
      "Triage: {{events}}",
      true,
      "Triage notes",
    );
    tick();
    await scheduler.settled();
    tick();
    await expect.poll(() => looks.length).toBe(1);
    looks[0]?.resolve(ARRIVED);
    await expect.poll(() => screened).toEqual(["n-2"]);
    pin();
    screening.resolve();
    await scheduler.settled();
    expect(inbox.allFor(FIRSTMATE_RECIPIENT)).toEqual([]);
    expect(store.get(rule.id)?.cursor).toBe("c1");
  });
});

describe("a look under way when a pin is saved, read through the cheap pin check", () => {
  it("drops its answer without reading what is connected again", async () => {
    const { scheduler, store, inbox, looks, finds, tick, pin } = setup(true);
    const rule = scheduler.create(SPEC, "Triage: {{events}}", true, "Triage notes");
    tick();
    await scheduler.settled();
    tick();
    await expect.poll(() => looks.length).toBe(1);
    const before = finds();
    pin();
    looks[0]?.resolve(ARRIVED);
    await scheduler.settled();
    expect(inbox.allFor(FIRSTMATE_RECIPIENT)).toEqual([]);
    expect(store.get(rule.id)?.cursor).toBe("c1");
    expect(finds()).toBe(before);
  });
});

describe("turning a rule on or resuming it under a pin", () => {
  it("refuses Turn on of a draft and Resume of a paused rule while pinned, and allows both once lifted", () => {
    const { scheduler, pin, unpin } = setup();
    const draft = scheduler.create(SPEC, "Triage: {{events}}", true, "Draft", undefined, {
      draft: true,
    });
    const paused = scheduler.pause(scheduler.create(SPEC, "Triage: {{events}}", true, "Paused").id);
    pin();
    expect(() => scheduler.update(draft.id, {}, { enable: true })).toThrow("pinned to D_Laptop");
    expect(scheduler.rule(draft.id).state).toBe("draft");
    expect(() => scheduler.resume(paused.id)).toThrow("pinned to D_Laptop");
    expect(scheduler.rule(paused.id).state).toBe("paused");
    unpin();
    expect(scheduler.update(draft.id, {}, { enable: true }).state).toBe("enabled");
    expect(scheduler.resume(paused.id).state).toBe("enabled");
  });
});
