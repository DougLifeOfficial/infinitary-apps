import { hostPlatform } from "../platform";
import { descendsFrom, readProcesses } from "./processResources";

export type ProcessGroupOwner = { owner: string; started: string };

/** Explicit ownership of processes and declared groups; no command-line guessing (folders: `workingFolders`). */
export class ProcessRoots {
  private readonly roots = new Map<number, string>();
  private readonly groups = new Map<number, ProcessGroupOwner>();
  private readonly callerRoots = new Map<number, string>();
  private readonly births = new Map<number, string>();
  private readonly registrations = new Map<number, object>();
  /** Roots whose callers the proof of a task command never names (a browser page start is not a command shell). */
  private readonly unproving = new Set<number>();
  private readonly protectedRoots = new Set<number>();

  add(pid: number, owner: string, protect = false, proves = true): () => void {
    const registration = this.begin(pid, proves);
    this.roots.set(pid, owner);
    if (!proves) this.unproving.add(pid);
    if (protect) this.protectedRoots.add(pid);
    return () => {
      // A later registration of the same number is its own: this one's release leaves it be.
      if (this.registrations.get(pid) !== registration) return;
      this.registrations.delete(pid);
      this.roots.delete(pid);
      this.unproving.delete(pid);
      this.births.delete(pid);
      this.protectedRoots.delete(pid);
    };
  }

  /**
   * A root for the proof of who called a task's command only: it is read by
   * `readCallers`, never by the resource or disk-brake readers, so it changes
   * neither a program's attribution nor when it is paused.
   */
  addCaller(pid: number, owner: string): () => void {
    const registration = this.begin(pid, true);
    this.callerRoots.set(pid, owner);
    return () => {
      if (this.registrations.get(pid) !== registration) return;
      this.registrations.delete(pid);
      this.callerRoots.delete(pid);
      this.births.delete(pid);
    };
  }

  /** A new registration of a number: nothing of an earlier one (birth, exclusion) carries over. */
  private begin(pid: number, proves: boolean): object {
    const registration = {};
    this.registrations.set(pid, registration);
    this.roots.delete(pid);
    this.callerRoots.delete(pid);
    this.protectedRoots.delete(pid);
    this.births.delete(pid);
    this.unproving.delete(pid);
    // Only Linux reads proof, and only for roots a command shell can descend from.
    if (proves && hostPlatform() === "linux") this.noteBirth(pid, registration);
    return registration;
  }

  /**
   * The birth stamp read for a root soon after it was registered, or none
   * while it is unread: a later program that took the number has another, so
   * the proof of a caller names no root by number alone (`callerProof.ts`).
   * A root is a program this app started, so a program at its number that the
   * app did not start, as one that replaced it before the table was read is,
   * is never stamped.
   */
  birthOf(pid: number): string | undefined {
    return this.births.get(pid);
  }

  private noteBirth(pid: number, registration: object): void {
    void readProcesses()
      .then((rows) => {
        const byPid = new Map((rows ?? []).map((candidate) => [candidate.pid, candidate]));
        const row = byPid.get(pid);
        if (
          row &&
          !row.exited &&
          this.registrations.get(pid) === registration &&
          descendsFrom(pid, process.pid, byPid) === true
        )
          this.births.set(pid, row.started);
      })
      .catch(() => undefined);
  }

  readCallers(): ReadonlyMap<number, string> {
    return new Map([
      ...this.callerRoots,
      ...[...this.roots].filter(([pid]) => !this.unproving.has(pid)),
    ]);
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
