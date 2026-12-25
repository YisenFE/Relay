// The text of whatever was thrown, for a result or a line in the debug log.
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
