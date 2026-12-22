import { describe, expect, it } from "vitest";
import { proveCaller } from "./callerProof";
import type { ProcessReading } from "./processResources";
import type { ShellGroup } from "./shellGroups";

const table = { peers: [] as number[], byPid: new Map<number, ProcessReading>() };
const read = async () => ({ peers: table.peers, byPid: table.byPid });

/**
 * Intent: INA-6 part 1, "Shell group claims": over every process tree up to
 * depth three, a caller is proven for its key's task exactly when it sits under
 * that task's root or in the task's own kept shell group, and under no other
 * task's. The table is the system's, so a stand-in of it is a typed fact here.
 *
 * Bound: a caller with up to three ancestors (depth three) under the app; each
 * of the four programs a root of no task, of A or of B; the caller's group
 * kept for no task, for A, for B or for A at another birth; the key naming A.
 */
const OWNERS = [undefined, "task-a", "task-b"] as const;
const GROUPS = ["none", "task-a", "task-b", "task-a stale"] as const;
const BORN = "Thu Nov 12 09:51:30 2026";
const row = (pid: number, parent: number, group: number, started = BORN): ProcessReading => ({
  pid,
  parent,
  group,
  started,
  residentBytes: 0,
});

/** The spec as the plan card words it: the nearest root and the kept group may each name a task, and every one named must be A. */
function expected(
  chain: (string | undefined)[],
  group: (typeof GROUPS)[number],
): "proven" | "another-task" | "no-task" {
  const root = chain.find((owner) => owner !== undefined);
  const kept = group === "none" || group === "task-a stale" ? undefined : group;
  const named = [root, kept].filter((owner): owner is string => owner !== undefined);
  if (named.some((owner) => owner !== "task-a")) return "another-task";
  return named.length > 0 ? "proven" : "no-task";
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
        for (const group of GROUPS) {
          // Pids 100 (the app), 101.. down to the caller, which has the highest number.
          const pids = Array.from({ length: nodes }, (_, i) => 101 + (nodes - 1 - i));
          const caller = pids[0] as number;
          const byPid = new Map<number, ProcessReading>([
            [1, row(1, 0, 1)],
            [100, row(100, 1, 100)],
          ]);
          pids.forEach((pid, i) => {
            const parent = i === nodes - 1 ? 100 : (pids[i + 1] as number);
            byPid.set(pid, row(pid, parent, pid === caller ? 900 : 100));
          });
          // A kept group counts only while its live leader has the birth kept with it.
          if (group !== "none")
            byPid.set(
              900,
              row(900, 1, 900, group === "task-a stale" ? "Fri Nov 13 01:00:00 2026" : BORN),
            );
          table.peers = [caller];
          table.byPid = byPid;
          const roots = new Map(
            pids.flatMap((pid, i) => (chain[i] ? [[pid, chain[i] as string] as const] : [])),
          );
          const kept: ShellGroup | undefined =
            group === "none"
              ? undefined
              : { owner: group.slice(0, 6), shellEnded: false, started: BORN };
          const proof = await proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
            appPid: 100,
            platform: "linux",
            read,
            roots: () => roots,
            shells: (g) => (g === 900 ? kept : undefined),
          });
          const want = expected(chain, group);
          expect(proof, `chain ${JSON.stringify(chain)} group ${group}`).toEqual(
            want === "proven"
              ? { status: "proven", taskId: "task-a" }
              : { status: "unproven", reason: want },
          );
          cases++;
        }
      }
    }
    expect(cases).toBe((3 + 9 + 27 + 81) * 4);
  });

  it("never credits a kept group whose leader is gone, and fails closed when any holder is unowned or another task's", async () => {
    const kept: ShellGroup = { owner: "task-a", shellEnded: false, started: BORN };
    const mine = (pid: number) => row(pid, 100, 900);
    table.byPid = new Map([
      [1, row(1, 0, 1)],
      [100, row(100, 1, 100)],
      [201, mine(201)],
      [202, row(202, 100, 202)],
    ]);
    const roots = new Map([[202, "task-a"]]);
    const run = (peers: number[], shells: (g: number) => ShellGroup | undefined) => {
      table.peers = peers;
      return proveCaller({ clientPort: 1, serverPort: 2 }, "task-a", {
        appPid: 100,
        platform: "linux",
        read,
        roots: () => roots,
        shells,
      });
    };
    // The group's leader is not in the table: nothing says the number is still the old group's.
    expect(await run([201], (g) => (g === 900 ? kept : undefined))).toEqual({
      status: "unproven",
      reason: "no-task",
    });
    // A holder of task A's own beside one that no task owns.
    table.byPid.set(900, row(900, 1, 900));
    expect(await run([202, 201], () => undefined)).toEqual({
      status: "unproven",
      reason: "no-task",
    });
    // A holder of task A's own beside one that cannot be read.
    expect(await run([202, 999], () => undefined)).toEqual({
      status: "unproven",
      reason: "unreadable",
    });
    // A holder of task A's own beside one in task B's root.
    roots.set(201, "task-b");
    expect(await run([202, 201], () => undefined)).toEqual({
      status: "unproven",
      reason: "another-task",
    });
    // Both roots are task A's.
    roots.set(201, "task-a");
    expect(await run([202, 201], () => undefined)).toEqual({ status: "proven", taskId: "task-a" });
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
});
