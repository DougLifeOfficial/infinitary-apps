import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The call a request belongs to, carried to the transport that sends it. A caller's last reach read runs at the
 * point bytes would leave, and it reads the caller that started that request: the context follows the request's
 * own async chain, so two callers sending identical bytes never read each other's reach, and no caller is inferred
 * from the payload. A request that leaves without a context has no caller to read, so it is not sent.
 */
type Context = { stands: () => string | undefined; refused?: string };

const current = new AsyncLocalStorage<Context>();

export const NO_CALLER_WORDS =
  // i18n-exempt: words served to the crew, which stay English
  "the call that made this request is not known, so nothing was sent";

/**
 * Run `send` as this caller. `stands` is the caller's reach read now (a refusal's words, or undefined to go on).
 * Resolves `refused` when the transport stopped the request at its last read, which sent nothing; any other
 * failure is the transport's own and may have left.
 */
export async function sendingAs<T>(
  stands: () => string | undefined,
  send: () => Promise<T>,
): Promise<{ value: T } | { refused: string }> {
  const context: Context = { stands };
  try {
    const value = await current.run(context, send);
    // A transport that reports its own failure as a result, not a throw, still sent nothing.
    return context.refused !== undefined ? { refused: context.refused } : { value };
  } catch (error) {
    if (context.refused !== undefined) return { refused: context.refused };
    throw error;
  }
}

/** The last read before a request leaves: why it must not, or undefined when it may. */
export function leavingNow(): string | undefined {
  const context = current.getStore();
  if (!context) return NO_CALLER_WORDS;
  const refused = context.stands();
  if (refused !== undefined) context.refused = refused;
  return refused;
}
