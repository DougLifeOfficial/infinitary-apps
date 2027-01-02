import { describe, expect, it } from "vitest";
import {
  DELEGATED_FIELDS_MAX,
  DELEGATED_RESOURCE_BYTES_MAX,
  DELEGATED_VALUE_MAX,
  DELEGATED_VALUES_MAX,
  delegatedLimitOver,
  delegatedResourceSchema,
} from "./delegatedReads";

/** The form names the limit an entry passes; the contract's refusal gives no reason (the approved plan's bounded sources). */
describe("the limit an entry's exact values pass", () => {
  it("names none for values inside every limit", () => {
    expect(delegatedLimitOver({ path: ["/repos/acme/api"] })).toBeUndefined();
  });

  it("names the number of inputs", () => {
    const many = Object.fromEntries(
      Array.from({ length: DELEGATED_FIELDS_MAX + 1 }, (_, n) => [`f${n}`, ["x"]]),
    );
    expect(delegatedLimitOver(many)).toEqual({
      limit: "fields",
      max: DELEGATED_FIELDS_MAX,
      count: DELEGATED_FIELDS_MAX + 1,
    });
  });

  it("names the input with too many values", () => {
    const values = Array.from({ length: DELEGATED_VALUES_MAX + 1 }, (_, n) => `v${n}`);
    expect(delegatedLimitOver({ path: values })).toEqual({
      limit: "values",
      field: "path",
      max: DELEGATED_VALUES_MAX,
      count: DELEGATED_VALUES_MAX + 1,
    });
  });

  it("names the input with a value that is too long", () => {
    expect(delegatedLimitOver({ path: ["x".repeat(DELEGATED_VALUE_MAX + 1)] })).toEqual({
      limit: "value",
      field: "path",
      max: DELEGATED_VALUE_MAX,
    });
  });

  it("names the total when each part is inside its own limit", () => {
    const fields = Object.fromEntries(
      Array.from({ length: 6 }, (_, n) => [`f${n}`, ["x".repeat(DELEGATED_VALUE_MAX)]]),
    );
    const over = delegatedLimitOver(fields);
    expect(over).toMatchObject({ limit: "total", max: DELEGATED_RESOURCE_BYTES_MAX });
    expect(delegatedResourceSchema.safeParse({ kind: "fields", fields }).success).toBe(false);
  });
});
