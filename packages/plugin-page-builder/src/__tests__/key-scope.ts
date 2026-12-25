/** An API key's scope, as a call takes it: its slugs, each with its row. */
export interface KeyScope {
  actorType: "apiKey";
  permissions: string[];
  grants: { slug: string; action: string; resource: string }[];
}

/**
 * The scope of an API key that holds `permissions`, for a call a test makes
 * as the key. A key holds the permission rows its scope carries, so each slug
 * is given with its row: one word of action, then the resource.
 */
export function keyScope(permissions: readonly string[]): KeyScope {
  return {
    actorType: "apiKey",
    permissions: [...permissions],
    grants: permissions.map(slug => {
      const at = slug.indexOf("-");
      return { slug, action: slug.slice(0, at), resource: slug.slice(at + 1) };
    }),
  };
}
