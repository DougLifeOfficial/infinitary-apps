import { describe, expect, it } from "vitest";
import { leavingNow, NO_CALLER_WORDS, sendingAs } from "./sendingContext";

/** Identical requests from two callers are each judged by their own reach at the last read, not by their bytes. */
describe("the last read before a request leaves", () => {
  const leave = async () => {
    // The transport's wait (a key, a lookup) comes before the read, as it does in each provider.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const stopped = leavingNow();
    if (stopped) throw new Error(stopped);
    return "sent";
  };

  it("reads each of two callers sending the same request by its own reach", async () => {
    const [kept, ended] = await Promise.all([
      sendingAs(() => undefined, leave),
      sendingAs(() => "its reach ended", leave),
    ]);
    expect(kept).toEqual({ value: "sent" });
    expect(ended).toEqual({ refused: "its reach ended" });
  });

  it("sends nothing from a request that no caller started", () => {
    expect(leavingNow()).toBe(NO_CALLER_WORDS);
  });

  it("reports a transport's own failure as its own, never as a refusal", async () => {
    await expect(
      sendingAs(
        () => undefined,
        async () => {
          throw new Error("connection reset");
        },
      ),
    ).rejects.toThrow("connection reset");
  });
});
