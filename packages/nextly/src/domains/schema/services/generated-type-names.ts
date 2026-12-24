/**
 * The names `generate:types` gives what it declares, shared with the OpenAPI
 * document, whose schema names are the same: a reader who knows `Posts` in
 * the types file finds `Posts` in the document.
 *
 * @module domains/schema/services/generated-type-names
 */

/** A slug as a type name: "blog-posts" and "blog_posts" are "BlogPosts". */
export function typeNameOfSlug(slug: string): string {
  return slug
    .split(/[-_]/)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join("");
}

/**
 * A field group's type name: "seo" is "SeoFieldGroup", "hero-section"
 * "HeroSectionFieldGroup". The suffix matches the `Config.fieldGroups` key,
 * so the generated file reads in one vocabulary.
 */
export function fieldGroupTypeName(slug: string): string {
  return typeNameOfSlug(slug) + "FieldGroup";
}

/** The built-in media row's type, as `nextly` exports it. */
export const BUILT_IN_MEDIA_TYPE_NAME = "MediaFile";

/**
 * `wanted` when nothing declared takes it, otherwise the first free
 * `Nextly<wanted>`, `Nextly<wanted>2`, ...
 */
export function freeTypeName(
  wanted: string,
  declared: ReadonlySet<string>
): string {
  if (!declared.has(wanted)) return wanted;
  let candidate = `Nextly${wanted}`;
  for (let n = 2; declared.has(candidate); n++) {
    candidate = `Nextly${wanted}${n}`;
  }
  return candidate;
}

/**
 * What a reference to `slug` names: a declared collection's own type first,
 * then the built-in user and media types, then the slug's name for a target
 * nothing here declares.
 */
export function referenceTarget(
  slug: string,
  isDeclaredCollection: (slug: string) => boolean
):
  | { readonly kind: "collection" | "undeclared"; readonly name: string }
  | { readonly kind: "user"; readonly name: "User" }
  | { readonly kind: "media" } {
  if (isDeclaredCollection(slug)) {
    return { kind: "collection", name: typeNameOfSlug(slug) };
  }
  if (slug === "users") return { kind: "user", name: "User" };
  if (slug === "media") return { kind: "media" };
  return { kind: "undeclared", name: typeNameOfSlug(slug) };
}
