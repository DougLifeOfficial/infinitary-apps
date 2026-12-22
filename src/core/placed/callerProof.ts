import type { CallerProof } from "@shared/callerProof";
import { hostPlatform } from "../platform";
import { type LoopbackEnds, loopbackPeers } from "./loopbackCaller";
import type { ProcessReading } from "./processResources";
import type { ShellGroup } from "./shellGroups";

/**
 * Whether a program that called over a task's channel is that task's own
 * (docs/integrations.md, "Who asked"): read the loopback peer as
 * `loopbackCaller` does, then name its task from the process table alone.
 *
 * A holder belongs to the task whose registered root (`ProcessRoots`: a Pi shell
 * job, a Claude or Antigravity client, a hook) is the nearest it descends
 * from, while that root's program has its registered birth, and to the task a
 * shell group is kept for while the group's live leader has the kept birth.
 * The call is proven for `taskId` only when every holder belongs to that task:
 * one no task owns, one unreadable, or one under or kept for another task
 * leaves it unproven. Only Linux is read; the Mac and Windows readers wait on
 * native proof.
 *
 * The app's own process is shared by every session, so a call from it, such as
 * the in-process command tool's, is unsupported: unproven, never proven.
 */
export async function proveCaller(
  ends: LoopbackEnds,
  taskId: string,
  options: {
    appPid?: number;
    /** Proof is read only where its scenarios run (Linux); any other system reads unsupported. */
    platform?: NodeJS.Platform;
    roots: () => ReadonlyMap<number, string>;
    /** The birth stamp kept for a registered root; with it, a root counts only while its program has that stamp. */
    birth?: (pid: number) => string | undefined;
    shells?: (group: number) => ShellGroup | undefined;
    /** The system's reading of the connection's holders and the process table; tests give a table of their own. */
    read?: (ends: LoopbackEnds) => ReturnType<typeof loopbackPeers>;
  },
): Promise<CallerProof> {
  if ((options.platform ?? hostPlatform()) !== "linux")
    return { status: "unproven", reason: "unsupported" };
  const read = await (options.read ?? ((at) => loopbackPeers(at, true)))(ends);
  if ("status" in read) return { status: "unproven", reason: read.status };
  const { peers, byPid } = read;
  const appPid = options.appPid ?? process.pid;
  const roots = options.roots();
  // Every holder of the connection must be the task's own: one program of
  // another task, or one whose owner cannot be named, leaves the call unproven.
  let reason: "another-task" | "no-task" | "unreadable" | "unsupported" | undefined;
  const note = (next: NonNullable<typeof reason>) => {
    if (reason === "another-task" || next === "another-task") reason = "another-task";
    else reason ??= next;
  };
  for (const pid of peers) {
    if (pid === appPid) {
      note("unsupported");
      continue;
    }
    const owners = new Set<string>();
    const rootOwner = nearestRootOwner(pid, roots, byPid, options.birth);
    if (rootOwner === undefined) note("unreadable");
    else if (rootOwner !== null) owners.add(rootOwner);
    const row = byPid.get(pid);
    if (row && options.shells)
      for (const owner of keptGroupOwners(row, byPid, options.shells)) owners.add(owner);
    if (owners.size === 0) {
      if (rootOwner !== undefined) note("no-task");
    } else if (owners.size > 1 || !owners.has(taskId)) note("another-task");
  }
  return reason ? { status: "unproven", reason } : { status: "proven", taskId };
}

/**
 * The tasks whose kept shell groups a program is positively in: the group's
 * birth stamp is kept and matches the stamp read for the program's group (or
 * its live leader), so a later program reusing a group number is never one.
 */
function keptGroupOwners(
  row: ProcessReading,
  byPid: ReadonlyMap<number, ProcessReading>,
  shells: (group: number) => ShellGroup | undefined,
): Set<string> {
  const owners = new Set<string>();
  for (const { group, started } of row.outerGroups ?? []) {
    const kept = shells(group);
    if (kept?.started !== undefined && kept.started === started) owners.add(kept.owner);
  }
  const kept = shells(row.group);
  if (kept?.started === undefined) return owners;
  const leader = byPid.get(row.group);
  const stamp =
    row.groupStarted ??
    (leader && !leader.exited && leader.group === row.group ? leader.started : undefined);
  if (stamp === kept.started) owners.add(kept.owner);
  return owners;
}

/**
 * The owner of the nearest root at or above a program; null when its chain
 * reaches the top with none, undefined when a parent is missing from the
 * table, so the answer is unknown.
 */
export function nearestRootOwner(
  pid: number,
  roots: ReadonlyMap<number, string>,
  byPid: ReadonlyMap<number, ProcessReading>,
  birth?: (pid: number) => string | undefined,
): string | null | undefined {
  let current = byPid.get(pid);
  if (!current) return undefined;
  const seen = new Set<number>();
  for (;;) {
    const owner = roots.get(current.pid);
    if (owner !== undefined) {
      if (current.exited) return undefined;
      return birth && birth(current.pid) !== current.started ? undefined : owner;
    }
    seen.add(current.pid);
    if (current.parent <= 0 || seen.has(current.parent)) return null;
    const parent = byPid.get(current.parent);
    if (!parent) return undefined;
    current = parent;
  }
}
