export type ProcessGroupOwner = { owner: string; started: string };

/** Explicit ownership of processes and declared groups; no command-line guessing (folders: `workingFolders`). */
export class ProcessRoots {
  private readonly roots = new Map<number, string>();
  private readonly groups = new Map<number, ProcessGroupOwner>();
  private readonly callerRoots = new Map<number, string>();
  private readonly protectedRoots = new Set<number>();

  add(pid: number, owner: string, protect = false): () => void {
    this.roots.set(pid, owner);
    if (protect) this.protectedRoots.add(pid);
    return () => {
      if (this.roots.get(pid) !== owner) return;
      this.roots.delete(pid);
      this.protectedRoots.delete(pid);
    };
  }

  /**
   * A root for the proof of who called a task's command only: it is read by
   * `readCallers`, never by the resource or disk-brake readers, so it changes
   * neither a program's attribution nor when it is paused.
   */
  addCaller(pid: number, owner: string): () => void {
    this.callerRoots.set(pid, owner);
    return () => {
      if (this.callerRoots.get(pid) === owner) this.callerRoots.delete(pid);
    };
  }

  readCallers(): ReadonlyMap<number, string> {
    return new Map([...this.callerRoots, ...this.roots]);
  }

  protected(): ReadonlySet<number> {
    return new Set(this.protectedRoots);
  }

  read(): ReadonlyMap<number, string> {
    return new Map(this.roots);
  }

  /** A group outlives its leader; a reused leader PID in another group is not this owner. */
  addGroup(group: number, owner: string, started: string): () => void {
    const claim = { owner, started };
    this.groups.set(group, claim);
    return () => {
      if (this.groups.get(group) === claim) this.groups.delete(group);
    };
  }

  readGroups(): ReadonlyMap<number, ProcessGroupOwner> {
    return new Map(this.groups);
  }
}

/** One registry in each app process, shared by its shell jobs and Claude clients. */
export const processRoots = new ProcessRoots();
