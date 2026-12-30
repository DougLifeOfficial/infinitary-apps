/**
 * A transport that sends under a shared check cannot tell two callers' identical requests apart, so identical
 * requests go one at a time: while one runs, its caller's last read (`hold`) is the only one on its key, and the
 * request leaving reads exactly that caller's reach, never another's.
 */
export class SameRequests {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly holds = new Map<string, () => string | undefined>();

  /** Run `send` once every earlier identical request has finished; `hold` is its caller's last read. */
  async run<T>(key: string, hold: () => string | undefined, send: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    let release = () => {};
    const tail = before.then(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    this.tails.set(key, tail);
    await before;
    this.holds.set(key, hold);
    try {
      return await send();
    } finally {
      this.holds.delete(key);
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  /** Why the request now leaving on this key must not be sent; undefined when it may, or none is running. */
  leaving(key: string): string | undefined {
    return this.holds.get(key)?.();
  }
}
