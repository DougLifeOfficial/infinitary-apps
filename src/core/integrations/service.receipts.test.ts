import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { IntegrationSettingsStore, IntegrationsService } from ".";
import type { IntegrationBinding, IntegrationConfirm } from "./binding";
import { IntegrationOutcomeUnknown } from "./binding";

/**
 * A place that asks the captain partway through an action hands the crew a
 * receipt: words naming what already ran, which no answer undoes. Those
 * words are the place's, so a key the connection holds can be among them.
 * Intent, from a review finding: the receipt passes the connection's
 * redactor at its source and wherever a saved one is reused - in a new
 * question, a recorded outcome and the outcome the task hears. The receipts
 * here are synthetic; the stand-in place's redactor replaces its one kept key.
 */

const KEY = "ya29.synthetic-kept-key";
const MARK = "[stand-in key]";
const RAN = `Before Notes asked, this action already ran Notes add_note (id n7-${KEY}), which no answer undoes.`;
const RAN_REDACTED =
  "Before Notes asked, this action already ran Notes add_note (id n7-[stand-in key]), which no answer undoes.";
const REASON = "Keep the reminder the captain asked for.";

const question = (ran?: string): IntegrationConfirm => ({
  message: "Add this note to the list?",
  options: [{ value: "ALLOW_ONCE", label: "Allow once" }],
  state: "approval-add_note-1",
  tool: "add_note",
  ...(ran === undefined ? {} : { ran }),
});

function fixture() {
  const store = new IntegrationSettingsStore(scratchDir("infinitary-receipts-"));
  const binding: IntegrationBinding = {
    kind: "mcp",
    connections: () => [
      {
        id: "mcp-notes",
        name: "Notes",
        account: "sam",
        health: "ok",
        actions: [
          {
            name: "add_note",
            label: "Add a note",
            effect: "changes",
            description: "Adds a note to the end of the list.",
            input: z.strictObject({ text: z.string() }),
          },
        ],
      },
    ],
    check: async () => {},
    remove: () => {},
    call: vi.fn(async () => ({ text: "1. Return the library books by Friday" })),
    redact: (text) => text.split(KEY).join(MARK),
  };
  const kept = new Map<string, IntegrationAsk>();
  const service = new IntegrationsService({
    bindings: [binding],
    store,
    asks: {
      keep: (_taskId, ask) => {
        kept.set(ask.id, ask);
      },
      take: (_taskId, id) => {
        const ask = kept.get(id);
        if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
        ask.sentAt = Date.now();
        return { ask };
      },
      record: (_taskId, id, outcome) => {
        const ask = kept.get(id);
        if (ask) ask.outcome = outcome;
      },
    },
  });
  const crew = service.forTask("task-1");
  const add = () =>
    crew.call(
      "Notes",
      "add_note",
      { text: "Return the library books by Friday" },
      undefined,
      REASON,
    );
  /**
   * A question an earlier build kept, its receipt as the place wrote it:
   * the same call the service keeps now, asked partway through.
   */
  const older = async (): Promise<IntegrationAsk> => {
    await add();
    const asked = [...kept.values()].at(-1);
    if (!asked) throw new Error("the call under Asks you keeps an ask");
    const ask: IntegrationAsk = { ...asked, id: "iaolderquest1", confirm: question(RAN) };
    kept.set(ask.id, ask);
    return ask;
  };
  return { service, binding, kept, add, older };
}

describe("a place's receipt for what already ran", () => {
  it("keeps a new receipt redacted in its question and the crew's answer", async () => {
    const f = fixture();
    f.service.setRule("mcp-notes", "add_note", true);
    vi.mocked(f.binding.call).mockResolvedValueOnce({ text: "", confirm: question(RAN) });

    const answer = await f.add();

    expect(answer.text).toContain(`Partly run: ${RAN_REDACTED} The rest waits:`);
    expect(answer.text).not.toContain(KEY);
    expect([...f.kept.values()].at(-1)?.confirm?.ran).toBe(RAN_REDACTED);
  });

  it("carries a saved receipt into the place's next question, the outcome and what the task hears, redacted", async () => {
    const f = fixture();
    const older = await f.older();
    vi.mocked(f.binding.call).mockResolvedValueOnce({ text: "", confirm: question() });

    const sent = await f.service.sendAsk("task-1", older.id, "once", "ALLOW_ONCE");

    expect(sent.outcome.kind).toBe("refused");
    const why = sent.outcome.kind === "refused" ? sent.outcome.why : "";
    expect(why).toContain(`${RAN_REDACTED} The rest has not run`);
    expect(f.kept.get(older.id)?.outcome).toEqual(sent.outcome);
    const again = f.kept.get(
      sent.outcome.kind === "refused" ? (sent.outcome.confirming ?? "") : "",
    );
    expect(again?.confirm?.ran).toBe(RAN_REDACTED);
    expect(JSON.stringify([...f.kept.values()].filter((ask) => ask.id !== older.id))).not.toContain(
      KEY,
    );
  });

  it("names a saved receipt, redacted, beside an unknown outcome", async () => {
    const f = fixture();
    const older = await f.older();
    vi.mocked(f.binding.call).mockRejectedValueOnce(
      new IntegrationOutcomeUnknown("The server dropped the connection after taking the note"),
    );

    const sent = await f.service.sendAsk("task-1", older.id, "once", "ALLOW_ONCE");

    expect(sent.outcome.kind).toBe("unknown");
    const why = sent.outcome.kind === "unknown" ? sent.outcome.why : "";
    expect(why).toContain("Do not repeat this call");
    expect(why.endsWith(` ${RAN_REDACTED}`)).toBe(true);
    expect(f.kept.get(older.id)?.outcome).toEqual(sent.outcome);
  });
});
