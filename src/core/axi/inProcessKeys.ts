/**
 * The key files held by a command tool that runs in the app's own process
 * (`crewCommandTool`), so a call from the app's own process is proven by its
 * session only for a key such a tool holds (`proveCaller`). A key no tool
 * holds in-process is never proven by being the app's own process.
 */
export const inProcessKeys = new Set<string>();
