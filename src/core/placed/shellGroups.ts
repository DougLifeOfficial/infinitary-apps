import { hostPlatform } from "../platform";
import { TaskService } from "../tasks/taskService";
import { nearestRootOwner } from "./callerProof";
import { descendsFrom, type ProcessReading, readProcesses } from "./processResources";
import { processRoots } from "./processRoots";
import { type WindowsJobs, windowsJobs } from "./windowsProcesses";

/**
 * A crewmate shell's own process group (docs/axi-commands.md, "Never the
 * crew's"): whose task it is, whether the shell that leads it has ended, and
 * the leader's birth stamp when the app read it (`claimShellGroup`), which a
 * program that later took the group's number does not share.
 */
export type ShellGroup = { owner: string; shellEnded: boolean; started?: string };

/**
 * The process groups crewmate shells started in, each kept after its shell
 * ends until its task closes (`forgetClosed`): a program the shell left running,
 * with `&` or nohup, is still in its group. A program that starts a group of
 * its own, as setsid and tmux do, is not.
 *
 * It is kept apart from `ProcessRoots.addGroup`, whose groups end with the run
 * that declared them and decide whose processor, memory and leftover programs
 * a program counts as: a group kept here until its task closes changes neither.
 */
export class ShellGroups {
  private readonly groups = new Map<number, ShellGroup>();
  private readonly owners = new Map<string, Set<number>>();

  /** `open` says whether an owner's task is still open; absent, every owner's is. */
  constructor(private readonly open: (owner: string) => boolean = () => true) {}

  /** A shell started leading `group` for `owner`, born at `started` when known; the answer marks its end. */
  add(group: number, owner: string, started?: string): () => void {
    // The system gives a number to a new group only once the old one is empty;
    // on Windows the app makes no job under a number whose old job still holds a program.
    const before = this.groups.get(group);
    if (before) this.owners.get(before.owner)?.delete(group);
    const shell: ShellGroup = { owner, shellEnded: false, ...(started ? { started } : {}) };
    this.groups.set(group, shell);
    const owned = this.owners.get(owner) ?? new Set<number>();
    owned.add(group);
    this.owners.set(owner, owned);
    return () => {
      shell.shellEnded = true;
    };
  }

  /**
   * `add` for a claim a shell made of its own accord: refused while the group
   * is kept for another task that is still open, so no task takes over
   * another's group by naming its number. The system gives a number to a new
   * group only once the old one is empty, so a kept group of an open task is
   * still the task's own.
   */
  claim(
    group: number,
    owner: string,
    started?: string,
    live?: (owner: string) => boolean,
  ): boolean {
    const kept = this.of(group);
    if (kept && kept.owner !== owner && (live?.(kept.owner) ?? true)) return false;
    this.add(group, owner, started);
    return true;
  }

  of(group: number): ShellGroup | undefined {
    const shell = this.groups.get(group);
    return shell && this.open(shell.owner) ? { ...shell } : undefined;
  }

  forgetClosed(owners: Iterable<string>): void {
    for (const owner of owners) {
      if (this.open(owner)) continue;
      for (const group of this.owners.get(owner) ?? []) this.groups.delete(group);
      this.owners.delete(owner);
    }
  }
}

/**
 * The home's shell groups, each the crew's while its task is open and
 * forgotten once it closes or is removed.
 */
export function shellGroupsOf(tasks: Pick<TaskService, "get" | "onChange">): ShellGroups {
  const groups = new ShellGroups((owner) => {
    const record = tasks.get(owner);
    return record !== undefined && !TaskService.isClosed(record);
  });
  tasks.onChange(({ taskIds, removed }) => groups.forgetClosed([...taskIds, ...removed]));
  return groups;
}

/**
 * A crewmate's shell told the task channel its process number
 * (`resources/axi-bin/infinitary-crew-shell`, which Claude's client and the
 * Windows `.cmd` task command launchers run through): keep its shell's group
 * for `owner`. The client starts
 * each command's shell leading a process group of its own, and the shell
 * runs the program as itself, or, when it does not replace itself, as its
 * child; so the group kept is the one the program or its parent leads.
 * The client also runs its servers and hooks through the program, inside
 * the client's group, which neither they nor the client leads, so none of
 * those is kept.
 * The leader must be a program this app started, directly or through
 * programs it started (`appPid`), never the app itself, and must descend
 * from a root registered for the claiming task (`ProcessRoots`), so no
 * program can name another's group, nor can another task's shell claim it; its birth stamp is kept with it, since the app
 * never hears that shell end.
 * Windows starts no group for the shell, so there the program itself, once
 * the app has checked it started it, leads a job the app makes, which
 * everything the command starts is in.
 */
export async function claimShellGroup(
  groups: Pick<ShellGroups, "claim" | "of">,
  owner: string,
  pid: number,
  options: {
    appPid?: number;
    /** The registered roots, by process number and owning task; the process's own unless named. */
    roots?: () => ReadonlyMap<number, string>;
    /** Whether a task still has commands granted; a group kept for a task that does not is claimable (a helper keeps every owner open, so openness alone says nothing). */
    live?: (owner: string) => boolean;
    /** Whether the grant that sent the claim still stands once the table was read. */
    claimant?: () => boolean;
    /** The birth stamp kept for a registered root, as `proveCaller` reads it; a root with none read yet is kept as before, a root with another one is not. */
    birth?: (pid: number) => string | undefined;
    read?: () => Promise<ProcessReading[] | null>;
    platform?: NodeJS.Platform;
    jobs?: Pick<WindowsJobs, "lead">;
  } = {},
): Promise<boolean> {
  const rows = await (options.read ?? readProcesses)();
  // The table read waited; a task revoked meanwhile keeps nothing.
  if (!rows || options.claimant?.() === false) return false;
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const roots = (options.roots ?? (() => processRoots.readCallers()))();
  const row = byPid.get(pid);
  if (!row || row.exited) return false;
  if ((options.platform ?? hostPlatform()) === "win32") {
    if (descendsFrom(pid, options.appPid ?? process.pid, byPid) !== true) return false;
    if (!underRootOf(pid, owner, roots, byPid, options.birth)) return false;
    // A job the app made for another open task is never led again, so refuse before making one.
    const kept = groups.of(pid);
    if (kept && kept.owner !== owner && (options.live?.(kept.owner) ?? true)) return false;
    // Inside the crew job, under the crew's memory ceiling (./windowsCrew.ts).
    const started = (options.jobs ?? windowsJobs).lead(pid, row.started, { owner });
    if (!started) return false;
    return groups.claim(pid, owner, started, options.live);
  }
  const leader = row.group === pid ? row : byPid.get(row.parent);
  if (!leader || leader.exited || leader.pid !== row.group || leader.group !== leader.pid)
    return false;
  if (!leader.started) return false;
  if (descendsFrom(leader.pid, options.appPid ?? process.pid, byPid) !== true) return false;
  if (!underRootOf(leader.pid, owner, roots, byPid, options.birth)) return false;
  return groups.claim(leader.pid, owner, leader.started, options.live);
}

/** Whether the nearest root a program descends from is `owner`'s, while that root's program has its registered birth. */
function underRootOf(
  pid: number,
  owner: string,
  roots: ReadonlyMap<number, string>,
  byPid: ReadonlyMap<number, ProcessReading>,
  birth?: (pid: number) => string | undefined,
): boolean {
  const tolerant = birth && ((root: number) => birth(root) ?? byPid.get(root)?.started);
  return nearestRootOwner(pid, roots, byPid, tolerant) === owner;
}
