import { describe, expect, it } from "vitest";
import type { SessionBinding } from "../session/session";
import { answerCall, type CallbackReach, type CallingTask } from "./placedCallbacks";
import type { PlacedSession } from "./placedSession";

// Intent: INA-6 part 1, "Computer that runs work": the home's own integration callback names the
// task from its record of the placed conversation and reads a missing or nonmatching proof as unproven.
function homeCallback() {
  const seen: unknown[] = [];
  const callbacks = {
    integrations: {
      call: async (
        _name: string,
        _action: string,
        _input: unknown,
        _signal: unknown,
        _reason: unknown,
        proof: unknown,
      ) => {
        seen.push(proof);
        return { text: "ok" };
      },
    },
  };
  const placed: CallingTask = {
    task: "t-home",
    deviceId: "studio",
    ledger: { begin: () => {} } as unknown as CallingTask["ledger"],
    live: async () => ({ callbacks }) as unknown as PlacedSession,
  };
  const reach = { host: () => undefined } as unknown as CallbackReach;
  const call = (proof?: object) =>
    answerCall(reach, placed, "inf:work:use-integration", {
      callId: "c-1",
      input: { name: "GitHub", action: "read", input: {}, ...(proof ? { proof } : {}) },
    });
  return { call, seen };
}

describe("the home's integration callback reading a computer's proof", () => {
  it("reads a request with no proof as unproven and unsupported", async () => {
    const { call, seen } = homeCallback();
    await call();
    expect(seen).toEqual([{ status: "unproven", reason: "unsupported" }]);
  });

  it("reads a proof naming another task as unproven for another task, and keeps one for its own", async () => {
    const { call, seen } = homeCallback();
    await call({ status: "proven", taskId: "t-other" });
    await call({ status: "proven", taskId: "t-home" });
    await call({ status: "unproven", reason: "no-task" });
    expect(seen).toEqual([
      { status: "unproven", reason: "another-task" },
      { status: "proven", taskId: "t-home" },
      { status: "unproven", reason: "no-task" },
    ]);
  });
});
