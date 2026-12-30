import { describe, expect, it } from "vitest";
import { SameRequests } from "./sameRequests";

/** INAF-10 part 2: a request leaving is read by its own caller's reach, never by another caller's identical request. */
describe("identical requests on one key", () => {
  it("run one at a time, and the request leaving reads only its own caller's hold", async () => {
    const same = new SameRequests();
    const left: string[] = [];
    const send = (who: string) => async () => {
      await Promise.resolve();
      left.push(`${who}:${same.leaving("GET /servers") ?? "ok"}`);
    };
    await Promise.all([
      same.run("GET /servers", () => "reach ended", send("task")),
      same.run("GET /servers", () => undefined, send("mate")),
    ]);
    expect(left).toEqual(["task:reach ended", "mate:ok"]);
    expect(same.leaving("GET /servers")).toBeUndefined();
  });

  it("lets a different request run at once", async () => {
    const same = new SameRequests();
    const order: string[] = [];
    let release = () => {};
    const slow = same.run(
      "a",
      () => undefined,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }).then(() => void order.push("a")),
    );
    await same.run(
      "b",
      () => undefined,
      async () => void order.push("b"),
    );
    release();
    await slow;
    expect(order).toEqual(["b", "a"]);
  });
});
