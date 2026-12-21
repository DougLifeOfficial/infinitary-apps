import { describe, expect, it } from "vitest";
import { callerProofWire, proofFromWire, proofToWire } from "./callerProof";

// Intent: INA-6 part 1, "Computer that runs work": the home names the task from its
// own record, and a computer that sends no proof reads as unproven.
describe("a computer's proof as the home reads it", () => {
  it("takes the proof only for the task the home placed", () => {
    expect(proofFromWire("t-home", { status: "proven", taskId: "t-home" })).toEqual({
      status: "proven",
      taskId: "t-home",
    });
    expect(proofFromWire("t-home", { status: "unproven", reason: "another-task" })).toEqual({
      status: "unproven",
      reason: "another-task",
    });
  });

  it("never rebinds a proof the computer made for another task", () => {
    expect(proofFromWire("t-home", { status: "proven", taskId: "t-other" })).toEqual({
      status: "unproven",
      reason: "another-task",
    });
  });

  it("reads an older computer, which sends none, as unproven and unsupported", () => {
    expect(proofFromWire("t-home", undefined)).toEqual({
      status: "unproven",
      reason: "unsupported",
    });
  });

  it("names its task over the wire for the home to check, and refuses a reason outside the set", () => {
    expect(proofToWire({ status: "proven", taskId: "t-elsewhere" })).toEqual({
      status: "proven",
      taskId: "t-elsewhere",
    });
    expect(callerProofWire.safeParse({ status: "unproven", reason: "because" }).success).toBe(
      false,
    );
  });
});
