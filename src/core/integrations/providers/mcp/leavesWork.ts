/** Whether this request body is a tool call or resource read, the requests a task's reach stops at the last read. */
export function leavesWork(init?: RequestInit): boolean {
  if (typeof init?.body !== "string") return false;
  try {
    const rpc = JSON.parse(init.body) as { method?: unknown };
    return rpc.method === "tools/call" || rpc.method === "resources/read";
  } catch {
    return false;
  }
}
