/**
 * A due-release lookup asked once per question: what one settlement needs to judge every
 * language of a document by the same decisions.
 *
 * @module domains/i18n/provenance/decided-once
 */
import type { ReleaseDecisions } from "../../releases/release-scope";
import type {
  ReleaseVisibility,
  RevealQuery,
} from "../../releases/release-visibility";

/**
 * `visibility`, asking its due releases once for each scope and instant: a later ask of the same
 * scope at the same instant takes the first answer, and any other is asked afresh. A failed ask is
 * not kept, so the next ask of that question tries again.
 */
export function decidedOnce(visibility: ReleaseVisibility): ReleaseVisibility {
  const decided = new Map<string, Promise<ReleaseDecisions>>();
  return {
    decisions: (query: RevealQuery) => {
      const key = JSON.stringify([
        query.scopeKind,
        query.scopeSlug,
        query.now.getTime(),
      ]);
      const known = decided.get(key);
      if (known !== undefined) return known;
      const asked = visibility.decisions(query);
      decided.set(key, asked);
      asked.catch(() => {
        // Forgotten only while it is still the one kept, so a later ask's answer stays.
        if (decided.get(key) === asked) decided.delete(key);
      });
      return asked;
    },
  };
}
