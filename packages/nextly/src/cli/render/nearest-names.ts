/**
 * Which names a misspelt word most likely meant: the one rule the CLI suggests by, for a word
 * under a group (`aliases.ts`) and for a collection or Single (`unknown-name.ts`).
 *
 * Near means what Commander's own command suggestions mean: at most three edits (a letter added,
 * removed, changed, or two neighbours swapped) and more than 40% alike, keeping only the closest.
 * A misspelt collection and a misspelt command are then suggested alike.
 *
 * In a module of its own that imports nothing, so a command that only refuses a word loads no
 * more than this to suggest one.
 *
 * @module cli/render/nearest-names
 * @experimental
 */

/** The most edits a suggested name may be from the word. */
const MOST_EDITS = 3;
/** How alike a suggested name must be, at least: the share of the longer one left unchanged. */
const LEAST_LIKENESS = 0.4;

/**
 * The edits between `a` and `b`: letters added, removed or changed, and two neighbours swapped,
 * each counting one (the optimal string alignment distance).
 */
function editsBetween(a: string, b: string): number {
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (__, j) =>
      i === 0 ? j : j === 0 ? i : 0
    )
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + change
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, rows[i - 2][j - 2] + 1);
      }
      rows[i][j] = best;
    }
  }
  return rows[a.length][b.length];
}

/** The names among `names` nearest `word`, in name order; none where none is near. */
export function nearestNames(word: string, names: readonly string[]): string[] {
  let fewest = MOST_EDITS + 1;
  let nearest: string[] = [];
  for (const name of new Set(names)) {
    const edits = editsBetween(word, name);
    const likeness = 1 - edits / Math.max(word.length, name.length);
    if (edits > MOST_EDITS || likeness <= LEAST_LIKENESS) continue;
    if (edits < fewest) {
      fewest = edits;
      nearest = [name];
    } else if (edits === fewest) {
      nearest.push(name);
    }
  }
  return nearest.sort();
}
