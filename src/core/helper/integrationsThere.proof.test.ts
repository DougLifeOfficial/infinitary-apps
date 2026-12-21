import { describe, expect, it } from "vitest";
import { integrationsAskedOfHome } from "./integrationsThere";

// Intent: INA-6 part 1, "Computer that runs work": the proof its channel read goes
// with the call only to a home that lists integration-caller-proof.
describe("a call from a computer that runs work", () => {
  const asked: object[] = [];
  const ask = async (_channel: string, input: object) => {
    asked.push(input);
    return { text: "ok" };
  };

  it("sends the proof to a home that reads it, naming its task for the home to check", async () => {
    asked.length = 0;
    const there = integrationsAskedOfHome(ask, undefined, () => true);
    await there.call("GitHub", "read", {}, undefined, undefined, {
      status: "proven",
      taskId: "t-here",
    });
    expect(asked).toEqual([
      { name: "GitHub", action: "read", input: {}, proof: { status: "proven", taskId: "t-here" } },
    ]);
  });

  it("sends none to a home that predates it, and none when its channel read none", async () => {
    asked.length = 0;
    await integrationsAskedOfHome(ask).call("GitHub", "read", {}, undefined, undefined, {
      status: "proven",
      taskId: "t-here",
    });
    await integrationsAskedOfHome(ask, undefined, () => true).call("GitHub", "read", {});
    expect(asked).toEqual([
      { name: "GitHub", action: "read", input: {} },
      { name: "GitHub", action: "read", input: {} },
    ]);
  });
});
