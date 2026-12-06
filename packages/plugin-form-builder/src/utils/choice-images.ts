/**
 * The media items a form's choices name by id: each option's `image`, with
 * where it sits in the stored fields (`options.image`, keys only, as the
 * library reads a value's path). The forms collection declares these
 * on its `fields` field (`mediaReferences`), so the media library lists the
 * form under an image's "Used in" and asks before the image is deleted.
 *
 * Every stored image counts, whether or not the field draws images now: one
 * kept while the field shows icons comes back when it shows images again.
 *
 * @module utils/choice-images
 */

/** Text with something in it. */
function filled(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** The media items a form's stored fields name by id, for the usage record. */
export function choiceImageReferences(
  value: unknown
): { path: string; mediaId: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(field => {
    const { name, options } = (field ?? {}) as {
      name?: unknown;
      options?: unknown;
    };
    if (!filled(name) || !Array.isArray(options)) return [];
    return options.flatMap(option => {
      const image = (option as { image?: unknown } | null)?.image;
      return filled(image) ? [{ path: "options.image", mediaId: image }] : [];
    });
  });
}
