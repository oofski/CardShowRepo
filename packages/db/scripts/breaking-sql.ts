/** Each of these can stop the version before, which still runs while the new one starts, and after a rollback. */
const BREAKING: Record<string, RegExp> = {
  drop: /\bdrop\b/,
  rename: /\brename\b/,
  'a new type': /\balter\s+type\b|\balter\s+(column\s+)?\S+\s+(set\s+data\s+)?type\b/,
  'set not null': /\bset\s+not\s+null\b/,
  'a new column that must be filled':
    /\badd\s+(?!constraint\b)(?!.*\b(default|generated)\b).*\bnot\s+null\b/,
  'a new rule': /\badd\s+(constraint|check|unique|primary|foreign|exclude)\b/,
};

/**
 * What a migration takes away from the version before, or undefined. A first line "-- contract: <why it does not
 * need it>" allows it. A table that the same migration makes is nobody's yet.
 */
export function findBreakingSql(file: string): string | undefined {
  if (/^-- contract: \S/.test(file)) return undefined;
  const sql = file.replaceAll(/--.*|'[^']*'/g, ' ').toLowerCase();
  const isNew = new Set(
    Array.from(sql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([^\s(]+)/g), (m) => m[1]),
  );
  for (const statement of sql.split(';')) {
    const table = /\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(\S+)/.exec(statement)?.[1];
    if (table !== undefined && isNew.has(table)) continue;
    // One statement can change several columns, and a default belongs to one of them.
    for (const part of statement.split(/,(?=\s*(?:add|alter|drop)\b)/)) {
      const line = part.replaceAll(/\s+/g, ' ').trim();
      const found = Object.entries(BREAKING).find(([, pattern]) => pattern.test(line));
      if (found !== undefined) return `${found[0]}: ${line}`;
    }
  }
  return undefined;
}
