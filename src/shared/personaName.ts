export function personaName(id: string): string {
  const separator = id.indexOf("/");
  return separator < 0 ? id : id.slice(separator + 1);
}
