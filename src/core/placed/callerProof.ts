import type { CallerProof } from "@shared/callerProof";
import { hostPlatform } from "../platform";
import { type LoopbackEnds, loopbackPeers } from "./loopbackCaller";
import type { ProcessReading } from "./processResources";

/**
 * Whether a program that called over a task's channel is that task's own
 * (docs/integrations.md, "Who asked"): read the loopback holders whole
 * (`loopbackPeers`, only where the system shows every program), then name
 * their task from the process table alone.
 *
 * A holder belongs to the task whose registered root (`ProcessRoots`: a Pi shell
 * job, a Claude or Antigravity client, a hook) is the nearest it descends
 * from, while that root's program has its registered birth. A kept shell
 * group names no task here: its claim is not verified against a root.
 * The call is proven for `taskId` only when every holder belongs to that task:
 * one no task owns, one unreadable, or one under another task's root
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
    const owner = nearestRootOwner(pid, roots, byPid, options.birth);
    if (owner === undefined) note("unreadable");
    else if (owner === null) note("no-task");
    else if (owner !== taskId) note("another-task");
  }
  return reason ? { status: "unproven", reason } : { status: "proven", taskId };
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
