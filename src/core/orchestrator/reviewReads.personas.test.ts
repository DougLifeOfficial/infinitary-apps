/**
 * The review of the persona editor: a review's first assignment after a quit, or a later one, is
 * read with the files its change touches, a conversation holding other persona instructions than
 * those files apply gives the turn back unspent, and a first read that fails keeps the prepared
 * assignment only while no guidance depends on the files it could not read.
 */
import { describe, expect, it } from "vitest";
import { UseOnRefusal } from "../placed/crewMachines";
import type { TaskRuntime } from "./crewRuntime";
import { ReviewReads, type ReviewReadsHost } from "./reviewReads";

const HEAD = "a".repeat(40);

function reads(options: { changed: boolean; guidance: boolean; unreadable?: boolean }) {
  const asked: string[][] = [];
  const review = {
    id: "review",
    parentId: "builder",
    shape: { kind: "review" },
    deviceId: null,
    delivery: { headSha: HEAD },
    prompt: "Review the shelf.",
    createdAt: 1,
  };
  const builder = { id: "builder", deviceId: null, delivery: {} };
  const host = {
    options: {
      tasks: {
        get: (id: string) => (id === "review" ? review : builder),
        delivery: { recordChangeEvidence: () => {} },
      },
      inbox: { get: () => undefined },
    },
    reviewFacts: async () => {
      if (options.unreadable) throw new Error("The builder's checkout could not be read.");
      return { headSha: HEAD, changedFiles: ["src/shop.ts"] };
    },
    briefs: () => ({
      personasChanged: (_id: string, files: readonly string[]) => {
        asked.push([...files]);
        return options.changed;
      },
      servesReviewGuidance: () => options.guidance,
    }),
    claimRepair: () => {},
    taskDelivery: () => undefined,
    outOfReach: () => false,
  } as unknown as ReviewReadsHost;
  return { reads: new ReviewReads(host), asked, task: { id: "review" } as TaskRuntime };
}

describe("a review's assignment and the persona instructions its conversation holds", () => {
  it("gives the turn back unspent when the conversation holds other persona instructions than its change's files apply", async () => {
    const { reads: owner, asked, task } = reads({ changed: true, guidance: true });
    await expect(owner.refreshReview(task)).rejects.toBeInstanceOf(UseOnRefusal);
    expect(asked).toEqual([["src/shop.ts"]]);
  });

  it("goes on to the assignment when the persona instructions are the same", async () => {
    const { reads: owner, task } = reads({ changed: false, guidance: true });
    await expect(owner.refreshReview(task)).rejects.toThrow("no recorded brief");
  });

  it("keeps the turn unspent when the first read of the change's files fails and guidance depends on them", async () => {
    const {
      reads: owner,
      asked,
      task,
    } = reads({ changed: true, guidance: true, unreadable: true });
    await expect(owner.refreshReview(task)).rejects.toThrow("could not be read");
    expect(asked).toEqual([]);
  });

  it("serves the prepared assignment when the first read fails and no guidance depends on the files", async () => {
    const { reads: owner, task } = reads({ changed: true, guidance: false, unreadable: true });
    await expect(owner.refreshReview(task)).resolves.toBeUndefined();
  });
});
