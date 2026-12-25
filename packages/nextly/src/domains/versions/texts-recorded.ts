/**
 * Whether a recorded value of a group or a repeater holds the texts translated inside it.
 *
 * @module domains/versions/texts-recorded
 */
import { isPlainObject as isPlainRecord } from "../../shared/lib/plain-copy";
import { instanceHeld } from "../field-groups/one-instance";
import {
  shapeOfRow,
  type SharedStructureShape,
  valueOf,
} from "../i18n/shared-structure";

/**
 * Whether `value` has a place for a translated text and names none at any of them: the structure
 * and the shared values alone. A text's key is what counts, whatever its value or its row's id, so
 * a text set empty is named. A group or a repeater inside that is missing or null names none of its
 * own. A value with no place for a text, a repeater without rows among them, lacks nothing.
 */
export function namesNoneOfItsTexts(
  value: unknown,
  shape: SharedStructureShape
): boolean {
  const places = textPlaces(value, shape);
  return places.length > 0 && !places.includes(true);
}

/** For each place a translated text has in `value`, at any depth, whether the value names it. */
function textPlaces(value: unknown, shape: SharedStructureShape): boolean[] {
  const held = valueOf(value);
  const levels = shape.kind === "group" ? [instanceHeld(held)] : held;
  if (!Array.isArray(levels)) return [];
  return levels.filter(isPlainRecord).flatMap(level => {
    const { texts, inner } = shapeOfRow(level, shape);
    return [
      ...texts.map(name => Object.hasOwn(level, name)),
      // `inner` lists only what has a translated text inside.
      ...Object.entries(inner).flatMap(([name, nested]) => {
        const inside = valueOf(level[name] ?? null);
        return inside === null ? [false] : textPlaces(inside, nested);
      }),
    ];
  });
}
