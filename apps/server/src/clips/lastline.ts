/** The line of a tool's output that says what went wrong: its last "ERROR" line; advice may follow it. Without one, the last line. */
export function lastLine(output: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines.filter((l) => /^ERROR\b/i.test(l)).pop() ?? lines.at(-1) ?? '').slice(0, 300);
}
