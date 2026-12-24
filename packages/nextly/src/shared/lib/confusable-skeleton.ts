/**
 * Text as the letters and digits it passes for: Unicode's UTS #39 skeleton,
 * read against the characters that pass for ASCII letters and digits.
 *
 * A word spelled with look-alikes (Cyrillic `е`, Lisu `ꓠ`, Coptic `ⲛ`, a
 * small capital `ɴ`) reads, as a skeleton, as the ASCII word it passes for,
 * so a check for that word catches every spelling Unicode's data names. The
 * data is Unicode's own (`confusable-prototypes.generated.ts`, generated from
 * a pinned version), never a list typed here.
 *
 * @module shared/lib/confusable-skeleton
 */
import { CONFUSABLE_PROTOTYPES } from "./confusable-prototypes.generated";

/** Each character that passes for ASCII letters or digits, with what it passes for. */
const PROTOTYPES: ReadonlyMap<string, string> = new Map(
  CONFUSABLE_PROTOTYPES.map(([point, prototype]) => [
    String.fromCodePoint(point),
    prototype,
  ])
);

/**
 * `text`'s skeleton toward ASCII: compatibility forms first made plain
 * (NFKC: full-width and mathematical letters), then UTS #39's skeleton
 * (decomposed, each character replaced by the letters or digits it passes
 * for, decomposed again). Accents come apart from their letters, and the
 * case of each letter is kept, as UTS #39 keeps it.
 */
export function asciiSkeleton(text: string): string {
  return Array.from(text.normalize("NFKC").normalize("NFD"))
    .map(character => PROTOTYPES.get(character) ?? character)
    .join("")
    .normalize("NFD");
}
