/**
 * What identifies one MCP request as it leaves, shared by the call that waits to send it and the guarded
 * fetch that sends it, so the request leaving is read by its own caller's reach (`SameRequests`).
 */
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, one]) => [key, sorted(one)]),
        )
      : value;

export const callKey = (server: string, method: string, params: unknown): string =>
  JSON.stringify([server, method, sorted(params ?? {})]);

/** The key of a tool call or resource read in a JSON-RPC body; undefined for any other request. */
export function requestKey(server: string, init?: RequestInit): string | undefined {
  if (typeof init?.body !== "string") return undefined;
  try {
    const rpc = JSON.parse(init.body) as { method?: unknown; params?: Record<string, unknown> };
    if (rpc.method === "tools/call")
      return callKey(server, rpc.method, {
        name: rpc.params?.name,
        arguments: rpc.params?.arguments,
      });
    if (rpc.method === "resources/read")
      return callKey(server, rpc.method, { uri: rpc.params?.uri });
  } catch {
    return undefined;
  }
  return undefined;
}
