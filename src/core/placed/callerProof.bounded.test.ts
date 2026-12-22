import { describe, expect, it } from "vitest";
import { universeWholeHere } from "../../../tests/helpers/procWhole";
import { proveCaller } from "./callerProof";
import { sameGeneration } from "./loopbackCaller";
import { procUniverseWhole } from "./openFiles";
import type { ProcessReading } from "./processResources";

const table = { peers: [] as number[], byPid: new Map<number, ProcessReading>() };
const read = async () => ({ peers: table.peers, byPid: table.byPid });

/**
 * Intent: INA-6 part 1: over every process tree up to depth three, a caller
 * is proven for its key's task exactly when the nearest root above it is that
 * task's, and under no other task's. The table is the system's, so a
 * stand-in of it is a typed fact here.
 *
 * Bound: a caller with up to three ancestors (depth three) under the app; each
 * of the four programs a root of no task, of A or of B; the key naming A.
 */
const OWNERS = [undefined, "task-a", "task-b"] as const;
const BORN = "Thu Nov 12 09:51:30 2026";
const row = (pid: number, parent: number, group: number, started = BORN): ProcessReading => ({
  pid,
  parent,
  group,
  started,
  residentBytes: 0,
});

/** The spec: the nearest root names the task, and it must be A. */
function expected(chain: (string | undefined)[]): "proven" | "another-task" | "no-task" {
  const root = chain.find((owner) => owner !== undefined);
  if (root === undefined) return "no-task";
  return root === "task-a" ? "proven" : "another-task";
}

describe("a caller's proof over every process tree up to depth three", () => {
  it("is proven exactly when only the key's task owns the caller", async () => {
    let cases = 0;
    for (let depth = 0; depth <= 3; depth++) {
      const nodes = depth + 1;
      const combos = OWNERS.length ** nodes;
      for (let n = 0; n < combos; n++) {
        const chain = Array.from(
          { length: nodes },
          (_, i) => OWNERS[Math.floor(n / OWNERS.length ** i) % OWNERS.length],
        );
        {
          // Pids 100 (the app), 101.. down to the caller, which has the highest number.
          const pids = Array.from({ length: nodes }, (_, i) => 101 + (nodes - 1 - i));
          const caller = pids[0] as number;
          const byPid = new Map<number, ProcessReading>([
            [1, row(1, 0, 1)],
            [100, row(100, 1, 100)],
          ]);
          pids.forEach((pid, i) => {
            const parent = i === nodes - 1 ? 100 : (pids[i + 1] as number);
            byPid.set(pid, row(pid, parent, 100));
          });
          table.peers = [caller];
          table.byPid = byPid;
          const roots = new Map(
            pids.flatMap((pid, i) => (chain[i] ? [[pid, chain[i] as string] as const] : [])),
          );
          const proof = await proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
            appPid: 100,
            platform: "linux",
            read,
            roots: () => roots,
          });
          const want = expected(chain);
          expect(proof, `chain ${JSON.stringify(chain)}`).toEqual(
            want === "proven"
              ? { status: "proven", taskId: "task-a" }
              : { status: "unproven", reason: want },
          );
          cases++;
        }
      }
    }
    expect(cases).toBe(3 + 9 + 27 + 81);
  });

  it("fails closed when any holder is unowned, unreadable or another task's", async () => {
    const mine = (pid: number) => row(pid, 100, 100);
    table.byPid = new Map([
      [1, row(1, 0, 1)],
      [100, row(100, 1, 100)],
      [201, mine(201)],
      [202, row(202, 100, 202)],
    ]);
    const roots = new Map([[202, "task-a"]]);
    const run = (peers: number[]) => {
      table.peers = peers;
      return proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
        appPid: 100,
        platform: "linux",
        read,
        roots: () => roots,
      });
    };
    // A holder of task A's own beside one that no task owns.
    expect(await run([202, 201])).toEqual({
      status: "unproven",
      reason: "no-task",
    });
    // A holder of task A's own beside one that cannot be read.
    expect(await run([202, 999])).toEqual({
      status: "unproven",
      reason: "unreadable",
    });
    // A holder of task A's own beside one in task B's root.
    roots.set(201, "task-b");
    expect(await run([202, 201])).toEqual({
      status: "unproven",
      reason: "another-task",
    });
    // Both roots are task A's.
    roots.set(201, "task-a");
    expect(await run([202, 201])).toEqual({ status: "proven", taskId: "task-a" });
  });

  it("reads a caller whose parent left the table as unreadable, and the app itself as unsupported", async () => {
    table.peers = [200];
    table.byPid = new Map([[200, row(200, 199, 200)]]);
    expect(
      await proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
        appPid: 100,
        platform: "linux",
        read,
        roots: () => new Map(),
      }),
    ).toEqual({ status: "unproven", reason: "unreadable" });
    table.peers = [100];
    table.byPid = new Map([[100, row(100, 1, 100)]]);
    // The app's own process serves every session, so a call from it is never proven.
    expect(
      await proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
        appPid: 100,
        platform: "linux",
        read,
        roots: () => new Map(),
      }),
    ).toEqual({ status: "unproven", reason: "unsupported" });
  });

  it("reads every system but Linux as unsupported, whatever its table says", async () => {
    table.peers = [300];
    table.byPid = new Map([
      [1, row(1, 0, 1)],
      [300, row(300, 1, 300)],
    ]);
    for (const platform of ["darwin", "win32"] as const)
      expect(
        await proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
          appPid: 100,
          platform,
          read,
          roots: () => new Map([[300, "task-a"]]),
        }),
      ).toEqual({ status: "unproven", reason: "unsupported" });
  });

  it("counts a root only while its program has the birth stamp kept for it", async () => {
    table.peers = [300];
    table.byPid = new Map([
      [1, row(1, 0, 1)],
      [300, row(300, 1, 300, "Fri Nov 13 01:00:00 2026")],
    ]);
    const prove = (kept: string | undefined) =>
      proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
        appPid: 100,
        platform: "linux",
        read,
        roots: () => new Map([[300, "task-a"]]),
        birth: () => kept,
      });
    expect(await prove("Fri Nov 13 01:00:00 2026")).toEqual({ status: "proven", taskId: "task-a" });
    // The number is another program's now, or its birth was never read.
    expect(await prove(BORN)).toEqual({ status: "unproven", reason: "unreadable" });
    expect(await prove(undefined)).toEqual({ status: "unproven", reason: "unreadable" });
  });

  it("takes a holder only when its birth and ancestry are one generation across the readings", () => {
    const tree = (parent: number, holder = BORN) => [
      row(1, 0, 1),
      row(50, 1, 50),
      row(60, parent, 60, holder),
    ];
    const same = tree(50);
    expect(sameGeneration([60], same, same, same)?.get(60)?.parent).toBe(50);
    // The number was another program's before the first reading ended.
    expect(sameGeneration([60], tree(50, "Fri Nov 13 01:00:00 2026"), same, same)).toBeUndefined();
    // The holder's parent changed between the last two readings.
    expect(sameGeneration([60], same, same, tree(1))).toBeUndefined();
    // An ancestor's birth changed between the last two.
    expect(
      sameGeneration([60], same, same, [
        row(1, 0, 1),
        row(50, 1, 50, "Fri Nov 13 01:00:00 2026"),
        row(60, 50, 60),
      ]),
    ).toBeUndefined();
    // A holder absent from the first reading.
    expect(sameGeneration([60], [row(1, 0, 1)], same, same)).toBeUndefined();
  });

  it.skipIf(process.platform !== "linux")(
    "sees this system as whole only where /proc shows every program, as the test helper reads it",
    async () => {
      expect(await procUniverseWhole()).toBe(await universeWholeHere());
    },
  );
});
