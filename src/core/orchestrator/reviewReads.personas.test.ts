/**
 * The review of the persona editor: a review's first assignment, after a quit or not, is read with the
 * files its change touches. A conversation holding other persona instructions than those files apply
 * gives the turn back unspent. A first read that fails, or reads no files, waits for the next sweep
 * while guidance depends on them and then delivers the same assignment, never closing the review.
 */
import { describe, expect, it } from "vitest";
import { intentOf } from "../../../tests/helpers/crewHarness";
import { NotOpenThere, UseOnRefusal } from "../placed/crewMachines";
import type { TaskRuntime } from "./crewRuntime";
import { ReviewReads, type ReviewReadsHost } from "./reviewReads";

const HEAD = "a".repeat(40);
const GUIDE = "Persona Payments\nCheck the totals.";

function reads(options: {
  changed?: boolean;
  guidance?: boolean;
  /** The reads of the builder's files, each answered in turn: an error, or the files the change touches. */
  files: (string[] | null | Error)[];
  /** The builder is closed and its computer out of reach. */
  gone?: boolean;
}) {
  const asked: string[][] = [];
  const answers = [...options.files];
  const review = {
    id: "review",
    parentId: "builder",
    shape: { kind: "review" },
    deviceId: null,
    delivery: { headSha: HEAD },
    intent: intentOf("Review the shelf"),
    prompt: "Review the shelf.",
    createdAt: 1,
  };
  const builder = {
    id: "builder",
    deviceId: null,
    delivery: {},
    title: "Sort the shelf",
    status: options.gone ? "merged" : "active",
  };
  const host = {
    options: {
      tasks: {
        get: (id: string) => (id === "review" ? review : builder),
        delivery: { recordChangeEvidence: () => {} },
      },
      inbox: { get: () => undefined },
    },
    reviewFacts: async () => {
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return {
        builderTitle: "Sort the shelf",
        builderGoal: "Sort the shelf",
        branch: "sort-shelf",
        headSha: HEAD,
        builderReport: "Sorted.",
        evidenceDir: "/there/evidence",
        changedFiles: next ?? null,
        history: [],
        allowed: [],
        proofFiles: [],
      };
    },
    briefs: () => ({
      reviewAssignment: async (_builder: string, _review: string, files: readonly string[]) => {
        asked.push([...files]);
        return { changed: options.changed === true, sections: [GUIDE] };
      },
      servesReviewGuidance: () => options.guidance !== false,
    }),
    claimRepair: () => {},
    taskDelivery: () => "direct-pr",
    outOfReach: () => options.gone === true,
  } as unknown as ReviewReadsHost;
  const owner = new ReviewReads(host);
  return { owner, asked, task: { id: "review" } as TaskRuntime, review };
}

describe("a review's assignment and the persona instructions its conversation holds", () => {
  it("gives the turn back unspent when the conversation holds other persona instructions than its change's files apply", async () => {
    const { owner, asked, task } = reads({ changed: true, files: [["src/shop.ts"]] });
    await expect(owner.refreshReview(task)).rejects.toBeInstanceOf(UseOnRefusal);
    expect(asked).toEqual([["src/shop.ts"]]);
  });

  it("serves the guidance read with the comparison on the first turn, the assignment brief unchanged", async () => {
    const { owner, task } = reads({ files: [["src/shop.ts"]] });
    const served = await owner.refreshReview(task);
    expect(served?.text).toContain(GUIDE);
  });

  it("waits for the next sweep, unspent, when the first read fails while guidance depends on it, then delivers the same assignment", async () => {
    const { owner, task } = reads({
      files: [new Error("The builder's checkout could not be read."), ["src/shop.ts"]],
    });
    await expect(owner.refreshReview(task)).rejects.toBeInstanceOf(NotOpenThere);
    expect(owner.awaitsBuilder({ id: "review", delivery: { headSha: HEAD } } as never)).toBe(true);
    owner.swept("review");
    expect((await owner.refreshReview(task))?.text).toContain(GUIDE);
  });

  it("does not read a change whose files were not listed as one with no files", async () => {
    const { owner, asked, task } = reads({ files: [null] });
    await expect(owner.refreshReview(task)).rejects.toBeInstanceOf(NotOpenThere);
    expect(asked).toEqual([]);
  });

  it("serves the prepared assignment when the first read fails and no guidance depends on the files", async () => {
    const { owner, task } = reads({ guidance: false, files: [new Error("unreadable")] });
    await expect(owner.refreshReview(task)).resolves.toBeUndefined();
  });

  it("ends the wait after three sweeps and tells the reviewer the guidance chosen by file was not applied", async () => {
    const failing = Array.from({ length: 4 }, () => new Error("The checkout lacks that commit."));
    const { owner, task } = reads({ files: failing });
    for (let sweep = 0; sweep < 3; sweep++) {
      await expect(owner.refreshReview(task)).rejects.toBeInstanceOf(NotOpenThere);
      owner.swept("review");
    }
    const served = await owner.refreshReview(task);
    expect(served?.text).toContain("could not be read");
    expect(served?.text).not.toContain(GUIDE);
  });

  it("does not wait on a builder that is closed and out of reach", async () => {
    const { owner, task } = reads({ gone: true, files: [new Error("unreachable")] });
    const served = await owner.refreshReview(task);
    expect(served?.text).toContain("could not be read");
  });
});
