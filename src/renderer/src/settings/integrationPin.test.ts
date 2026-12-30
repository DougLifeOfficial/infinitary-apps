import { describe, expect, it } from "vitest";
import { pinPatch, showsPinField } from "./integrationSplit";

/**
 * INAF-6's approved plan, part 5: a newer view in front of a strict older home
 * (whose rows never carry `canPin`) hides the computer field and saves ordinary
 * Use on without an `onlyOn`, which that home would refuse.
 */
describe("the pin field against a home that does not list canPin", () => {
  const older: { canPin?: true; onlyOn?: string } = {};
  it("hides the field and keeps the save to Use on, even with a choice pending", () => {
    expect(showsPinField(older, 2)).toBe(false);
    expect(pinPatch(older, "dev-laptop")).toEqual({});
  });
  it("shows the field and carries a pending choice, or a lift, for a home that lists it", () => {
    expect(showsPinField({ canPin: true }, 1)).toBe(true);
    expect(pinPatch({ canPin: true }, "dev-laptop")).toEqual({ onlyOn: "dev-laptop" });
    expect(pinPatch({ canPin: true }, null)).toEqual({ onlyOn: null });
    expect(pinPatch({ canPin: true }, undefined)).toEqual({});
  });
  it("keeps the field to lift a pin after the last work computer is gone", () => {
    expect(showsPinField({ canPin: true }, 0)).toBe(false);
    expect(showsPinField({ canPin: true, onlyOn: "gone" }, 0)).toBe(true);
  });
});
