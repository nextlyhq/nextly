/**
 * Blog Template Seed Script
 *
 * Exports a `seed({ nextly, config })` function that populates demo content
 * (roles, posts, categories, tags, navigation, site-settings,
 * homepage, newsletter form). Triggered from the auth-gated POST
 * route at `src/app/admin/api/seed/route.ts` — the route validates
 * the caller has a super-admin session, then constructs an
 * authenticated Nextly instance and passes it here. Idempotent —
 * safe to re-run.
 *
 * Schema is now created via SQL migrations (boot-time auto-apply),
 * so this seed only handles content population (Phase C).
 *
 * Media files resolve local-first, then from a configurable GitHub
 * base URL as fallback, with per-file failures captured in an
 * end-of-run summary.
 */

import fs from "fs";
import path from "path";

import type { Nextly, SingleSlug } from "nextly";

import { ownPostsUnlessPublisher } from "../../access/own-posts";

/**
 * Structured summary of what the seed produced. Returned to the
 * /admin/api/seed POST handler so the dashboard card can render
 * "3 Roles · 12 Posts · 14/14 Media" chips on success.
 */
export interface SeedSummary {
  rolesCreated: number;
  usersCreated: number;
  categoriesCreated: number;
  tagsCreated: number;
  postsCreated: number;
  mediaUploaded: number;
  mediaSkipped: number;
}

export interface SeedResult {
  message: string;
  summary: SeedSummary;
  warnings: string[];
}

// Role definitions for the three content roles the blog template seeds.
// Inlined (rather than imported from a sibling file) because the CLI
// only copies `seed-data.json` and `media/` from the template's seed/
// folder into the scaffolded project - arbitrary .ts files under seed/
// do not survive scaffolding. Keeping the role seed here means it
// ships end-to-end.
//
// Fine-grained permissions are intentionally not assigned on these
// roles. Permissions auto-generate when collections register and are
// wired to the `super-admin` role on first boot. Configure per-role
// permissions via the admin UI at /admin/roles/<slug> or with
// nextly.roles.setPermissions({...}).
const TEMPLATE_ROLES = [
  {
    slug: "admin",
    name: "Administrator",
    description:
      "Full access to all content, taxonomy, media, and user management.",
    level: 100,
  },
  {
    slug: "editor",
    name: "Editor",
    description:
      "Can create, edit, and publish any post. Manages authors, categories, tags, and media.",
    level: 50,
  },
  {
    slug: "author",
    name: "Author",
    description:
      "Can draft and edit posts, but not publish them; on a code-first blog only their own, which they may also delete. Reads taxonomy.",
    level: 10,
  },
] as const;

/**
 * How many candidates to consider for one address. `search` matches the email
 * column with LIKE, so a full address narrows to a handful of rows; this bound
 * exists so a pathological match set cannot turn the lookup into a table scan.
 */
const EMAIL_MATCH_LIMIT = 200;

/**
 * The user with exactly this email, or null.
 *
 * Narrowed with `search` and then compared exactly, rather than paged. Two
 * separate reasons, and the second is not obvious:
 *
 * 1. The users namespace does not filter. It forwards pagination, `search` and
 *    the verification/password flags to its service and drops anything else, so
 *    a `where` clause type-checks and returns the first arbitrary user. The
 *    caller treats a result as "this account exists" and rewrites its roles, so
 *    a wrong row here rewrites the wrong account.
 * 2. Paging cannot be relied on to visit every user. `listUsers` applies LIMIT
 *    and OFFSET after LEFT JOINing the role tables and then groups the rows by
 *    user, while its total counts base users — so one user holding three roles
 *    consumes three rows of the page, and a scan driven by `hasNext` can end
 *    before reaching a later account.
 *
 * `search` is not sufficient on its own either: it also spans name and custom
 * text fields, so a user whose display name contains someone else's address
 * would match. The exact comparison below is what identifies the account;
 * `search` only makes the candidate set small enough to read in one page.
 *
 * Comparison is case-insensitive because addresses are stored as entered while
 * mail routing is not case-sensitive on the domain, so a re-run differing only
 * in case must find the same account rather than create a second.
 */
async function findUserByEmail(
  nextly: Nextly,
  email: string
): Promise<Record<string, unknown> | null> {
  const target = email.toLowerCase();

  const result = await nextly.users.find({
    overrideAccess: true,
    search: email,
    limit: EMAIL_MATCH_LIMIT,
  });

  return (
    result.items.find(
      candidate =>
        typeof candidate.email === "string" &&
        candidate.email.toLowerCase() === target
    ) ?? null
  );
}

/**
 * The only posts permissions the author role is given. Named rather than
 * withheld, so an action a site adds later (`manage-posts`, say) is not
 * handed to authors by default. Publish is withheld: it would reach every
 * post (see pickPermissionIdsForRoles). Delete is added only where Posts'
 * delete rule limits it to the author's own posts.
 */
const AUTHOR_POST_ACTIONS = new Set(["create", "read", "update"]);

/**
 * Whether this install's Posts limits a delete to the posts the caller wrote:
 * its `delete` rule is `ownPostsUnlessPublisher`. A code-first blog registers
 * Posts with it. A visual blog registers no code collections, and the Posts
 * its migration creates carries no rule, since the Schema Builder can't store
 * a function: there the permission alone decides a delete, and granting it
 * to authors would let each delete every post.
 */
export function postsLimitDeletesToTheirAuthor(config: {
  readonly collections?: ReadonlyArray<{
    readonly slug: string;
    readonly access?: { readonly delete?: unknown };
  }>;
}): boolean {
  return (config.collections ?? []).some(
    collection =>
      collection.slug === "posts" &&
      collection.access?.delete === ownPostsUnlessPublisher
  );
}

/**
 * Pick permission IDs appropriate for each role. Fetches the catalog of
 * auto-generated collection/single permissions (registered by Nextly
 * during collection sync) and slices it per role scope.
 *
 * - admin: every permission in the system (broad default - tighten via
 *   /admin/roles/<slug> after seeding).
 * - editor: content + media permissions.
 * - author: posts (create, read, update) + media and read-only access to
 *   the content taxonomy, and delete on posts where `authorsDeleteOwnPosts`
 *   says Posts' rule limits it to the posts they wrote (see
 *   postsLimitDeletesToTheirAuthor). No publish on posts: it is not limited
 *   that way, and would reach every post. An editor publishes.
 *
 * Returns an empty array if fetching permissions fails; callers still
 * get a "at least one permission required" error from the core service
 * in that case and the role will be skipped with a warning.
 */
export async function pickPermissionIdsForRoles(
  nextly: Nextly,
  options: { authorsDeleteOwnPosts: boolean }
): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = { admin: [], editor: [], author: [] };
  try {
    const all = await nextly.permissions.find({
      overrideAccess: true,
      limit: 500,
    });
    const perms = all.items;
    out.admin = perms.map(p => (p as { id: string }).id);
    out.editor = perms
      .filter(p => {
        const resource = (p as { resource?: string }).resource;
        return (
          resource === "posts" ||
          resource === "authors" ||
          resource === "categories" ||
          resource === "tags" ||
          resource === "media" ||
          resource === "form-submissions"
        );
      })
      .map(p => (p as { id: string }).id);
    out.author = perms
      .filter(p => {
        const resource = (p as { resource?: string }).resource;
        const action = (p as { action?: string }).action;
        if (resource === "media") return true;
        if (resource === "posts") {
          return (
            AUTHOR_POST_ACTIONS.has(action ?? "") ||
            (options.authorsDeleteOwnPosts && action === "delete")
          );
        }
        if (
          (resource === "authors" ||
            resource === "categories" ||
            resource === "tags") &&
          action === "read"
        ) {
          return true;
        }
        return false;
      })
      .map(p => (p as { id: string }).id);
  } catch (err) {
    console.log(
      `  Warning: could not list permissions: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return out;
}

async function seedRoles(
  nextly: Nextly,
  options: { authorsDeleteOwnPosts: boolean }
): Promise<{ idsBySlug: Record<string, string>; created: number }> {
  const roleIdBySlug: Record<string, string> = {};
  let created = 0;

  // First pass: find any existing roles by listing.
  try {
    const existing = await nextly.roles.find({
      overrideAccess: true,
      limit: 100,
      page: 1,
    });
    for (const role of TEMPLATE_ROLES) {
      const match = existing.items.find(
        r => (r as { slug?: string }).slug === role.slug
      );
      if (match) roleIdBySlug[role.slug] = (match as { id: string }).id;
    }
  } catch (err) {
    console.log(
      `  Warning: could not list roles: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // Second pass: create any roles that weren't found. Pass through the
  // curated permission-ID list so the core validator
  // ("At least one permission is required to create a role") is
  // satisfied. Requires the Direct API to forward permissionIds through
  // `data.permissionIds` (wired up in packages/nextly Direct API rbac
  // namespace).
  const rolePermissionIds = await pickPermissionIdsForRoles(nextly, options);
  for (const role of TEMPLATE_ROLES) {
    if (roleIdBySlug[role.slug]) continue;
    const permissionIds = rolePermissionIds[role.slug] ?? [];
    if (permissionIds.length === 0) {
      console.log(
        `  Warning: no permissions resolved for "${role.slug}", skipping. ` +
          "Create the role via /admin/roles and re-run the seed."
      );
      continue;
    }
    try {
      const createdRole = await nextly.roles.create({
        overrideAccess: true,
        data: {
          name: role.name,
          slug: role.slug,
          description: role.description,
          level: role.level,
          permissionIds,
        },
      });
      roleIdBySlug[role.slug] = createdRole.item.id as string;
      created++;
      console.log(
        `  Seeded role: ${role.slug} (${permissionIds.length} permissions)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(
        `  Warning: could not create role "${role.slug}": ${msg}. ` +
          "Create it via /admin/roles and re-run the seed."
      );
    }
  }

  return { idsBySlug: roleIdBySlug, created };
}

interface SeedMediaConfig {
  baseUrl?: string;
}

export interface SeedData {
  // Optional. Lets the template fetch missing media from a public URL when
  // the local file is absent (e.g. user deleted it, scaffold skipped it).
  seedMedia?: SeedMediaConfig;
  // Users double as authors in this template (users-as-authors
  // pattern). `slug`, `bio`, and `avatarUrl` are user-extension
  // scalar fields (see ../configs/codefirst.config.ts). `avatarUrl`
  // can be either a full URL or a filename; relative filenames get
  // prefixed with `seedMedia.baseUrl` at seed time. Either way the file is
  // also uploaded into the media library as the author profile's avatar: a
  // filename from the media folder (else `seedMedia.baseUrl`), a full URL
  // fetched as it is. One that can't be loaded leaves the profile without an
  // avatar and is reported in the seed's warnings.
  users: Array<{
    name: string;
    email: string;
    password: string;
    slug: string;
    bio: string;
    avatarUrl?: string;
    /**
     * Role slug to assign. Must match a role seeded by `seedRoles`
     * (`admin`, `editor`, or `author`). Missing role silently falls
     * through without assignment - the user still exists but has
     * no content role.
     */
    role?: "admin" | "editor" | "author";
  }>;
  categories: Array<{
    name: string;
    slug: string;
    icon?: string;
    description: string;
  }>;
  tags?: Array<{
    name: string;
    slug: string;
    description: string;
  }>;
  posts: Array<{
    title: string;
    slug: string;
    excerpt: string;
    author: string;
    categories: string[];
    tags?: string[];
    featured?: boolean;
    seo?: {
      metaTitle?: string;
      metaDescription?: string;
      canonical?: string;
      noindex?: boolean;
    };
    publishedAt: string;
    status: string;
    featuredImage: string;
    content: Record<string, unknown>;
  }>;
  siteSettings: {
    siteName: string;
    tagline: string;
    siteDescription: string;
    logo: string;
    social: {
      twitter?: string;
      github?: string;
      linkedin?: string;
    };
  };
  navigation?: {
    headerLinks?: Array<{
      label: string;
      href: string;
      openInNewTab?: boolean;
    }>;
    footerReadLinks?: Array<{ label: string; href: string }>;
    showThemeToggle?: boolean;
    showSearchIcon?: boolean;
  };
  homepage?: {
    heroTitle?: string;
    heroSubtitle?: string;
    showFeaturedPost?: boolean;
    featuredSectionTitle?: string;
    showLatestPosts?: boolean;
    latestSectionTitle?: string;
    latestPostsCount?: number;
    showCategoryStrip?: boolean;
    showNewsletterCta?: boolean;
    newsletterHeading?: string;
    newsletterSubheading?: string;
  };
}

type UploadOutcome =
  | { id: string }
  | {
      miss: string;
      reason: "not-found" | "fetch-failed" | "upload-failed";
      detail?: string;
    };

/**
 * Determine the MIME type from a file extension.
 */
function getMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  const mimeTypes: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
  };
  return mimeTypes[ext] || "application/octet-stream";
}

/** Whether a seed's media value is an absolute http or https address. */
const isAbsoluteAddress = (value: string): boolean =>
  /^https?:\/\//i.test(value);

/**
 * The file name an absolute address names, for the media record: the last
 * segment of its path, or a neutral name when it ends in a slash.
 */
function fileNameOf(address: string): string {
  try {
    const last = new URL(address).pathname.split("/").pop() ?? "";
    return decodeURIComponent(last) || "seed-media";
  } catch {
    return "seed-media";
  }
}

type FetchedMedia =
  | { buffer: Buffer; source: "remote"; contentType?: string }
  | { error: "fetch-failed"; detail?: string };

/**
 * Fetch one file over the network, with a 10 second timeout per attempt: a
 * 5xx answer is tried once more, a 4xx is final, and a network failure is
 * tried once more. Never throws.
 */
async function fetchSeedMedia(url: string): Promise<FetchedMedia> {
  const attempt = async (): Promise<Response> =>
    fetch(url, { signal: AbortSignal.timeout(10_000) });
  const read = async (res: Response): Promise<FetchedMedia> => {
    const arrayBuffer = await res.arrayBuffer();
    const contentType = res.headers.get("content-type") ?? undefined;
    return {
      buffer: Buffer.from(arrayBuffer),
      source: "remote",
      ...(contentType ? { contentType } : {}),
    };
  };

  try {
    let res = await attempt();
    if (!res.ok) {
      // Retry once on 5xx; 4xx is permanent
      if (res.status >= 500 && res.status < 600) {
        res = await attempt();
      }
      if (!res.ok) {
        return { error: "fetch-failed", detail: `HTTP ${res.status}` };
      }
    }
    return await read(res);
  } catch {
    // One network-level retry: the first failure's reason is not needed to try again.
    try {
      const res = await attempt();
      if (!res.ok) {
        return { error: "fetch-failed", detail: `HTTP ${res.status}` };
      }
      return await read(res);
    } catch (err2) {
      return {
        error: "fetch-failed",
        detail: err2 instanceof Error ? err2.message : String(err2),
      };
    }
  }
}

/**
 * Load one seed media file. An absolute http or https address, which custom
 * seed data may give, is fetched as it is. A file name is read from local
 * disk first, then fetched from seedMedia.baseUrl + filename if that is set.
 * Returns the buffer and its source, or an error descriptor if every path
 * fails.
 */
async function resolveSeedMedia(
  filename: string,
  seedMedia?: SeedMediaConfig
): Promise<
  | { buffer: Buffer; source: "local" | "remote"; contentType?: string }
  | { error: "not-found" | "fetch-failed"; detail?: string }
> {
  if (isAbsoluteAddress(filename)) return fetchSeedMedia(filename);

  // Local disk first. Co-located with this file under
  // src/endpoints/seed/media.
  const localPath = path.join(
    process.cwd(),
    "src",
    "endpoints",
    "seed",
    "media",
    filename
  );
  if (fs.existsSync(localPath)) {
    return { buffer: fs.readFileSync(localPath), source: "local" };
  }

  // Remote fallback
  if (!seedMedia?.baseUrl) {
    return { error: "not-found" };
  }

  return fetchSeedMedia(
    seedMedia.baseUrl.endsWith("/")
      ? seedMedia.baseUrl + filename
      : `${seedMedia.baseUrl}/${filename}`
  );
}

/**
 * Upload a seed media file. Never throws - returns a typed outcome so callers
 * can aggregate misses into an end-of-run summary.
 */
async function uploadMediaFile(
  nextly: Nextly,
  filename: string,
  altText: string,
  seedMedia?: SeedMediaConfig
): Promise<UploadOutcome> {
  const resolved = await resolveSeedMedia(filename, seedMedia);

  if ("error" in resolved) {
    return { miss: filename, reason: resolved.error, detail: resolved.detail };
  }

  // An absolute address names its file by its path; its type comes from the
  // name's extension, else from what the server said it sent.
  const name = isAbsoluteAddress(filename) ? fileNameOf(filename) : filename;
  const byName = getMimeType(name);
  const mimetype =
    byName === "application/octet-stream" && resolved.contentType
      ? resolved.contentType.split(";")[0].trim()
      : byName;

  try {
    const media = await nextly.media.upload({
      overrideAccess: true,
      file: {
        data: resolved.buffer,
        name,
        mimetype,
        size: resolved.buffer.length,
      },
      altText,
    });
    return { id: media.id as string };
  } catch (err) {
    return {
      miss: filename,
      reason: "upload-failed",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Main seed function. Invoked from the auth-gated POST route at
 * `src/app/admin/api/seed/route.ts`. Receives a Nextly instance the
 * route has already initialised with `{ config }` and a verified
 * super-admin session, and that same config: it says whether Posts limits
 * an author's deletes to their own posts, which decides whether the author
 * role is given `delete-posts`.
 *
 * Schema is created via SQL migrations (boot-time auto-apply).
 * This function only populates demo content (Phase C).
 */
/**
 * Patch a post an earlier seed run created: its categories and tags, in case
 * they were lost, and its byline when it has none, in case its author's
 * profile could not be made then. A byline the post already has is kept, so
 * a credit an editor changed since stays theirs. Sent with the version the
 * lookup read it at, so a change to the post made since refuses the patch
 * rather than being overwritten by it.
 */
export async function patchSeededPost(
  nextly: Pick<Nextly, "update">,
  existing: Record<string, unknown>,
  links: { categories: unknown[]; tags: unknown[]; byline?: string }
): Promise<void> {
  const rev = existing._rev;
  const credited =
    existing.byline !== undefined &&
    existing.byline !== null &&
    existing.byline !== "";
  await nextly.update({
    overrideAccess: true,
    collection: "posts",
    id: String(existing.id),
    data: {
      categories: links.categories.length > 0 ? links.categories : undefined,
      tags: links.tags.length > 0 ? links.tags : undefined,
      ...(links.byline && !credited ? { byline: links.byline } : {}),
      ...(typeof rev === "string" ? { _rev: rev } : {}),
    },
  });
}

/**
 * Write the demo content of the site's Singles: settings, navigation and the
 * homepage. Seed content is set whatever the Singles hold, so each write
 * says so with `_overwrite`.
 *
 * A write that fails fails the seed, naming the Single: a site without its
 * Singles' demo copy is not seeded, and the load is recorded as failed so it
 * can be run again. Running it again is safe, since each write overwrites.
 */
export async function seedSingles(
  nextly: Pick<Nextly, "updateSingle">,
  seedData: Pick<SeedData, "siteSettings" | "navigation" | "homepage">
): Promise<void> {
  const write = async (slug: SingleSlug, data: Record<string, unknown>) => {
    console.log(`  Updating ${slug}...`);
    try {
      await nextly.updateSingle({
        overrideAccess: true,
        slug,
        data: { ...data, _overwrite: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`The seed could not write the ${slug} Single: ${msg}`, {
        cause: err,
      });
    }
  };
  await write("site-settings", {
    title: seedData.siteSettings.siteName,
    siteName: seedData.siteSettings.siteName,
    tagline: seedData.siteSettings.tagline,
    siteDescription: seedData.siteSettings.siteDescription,
    social: seedData.siteSettings.social,
  });
  if (seedData.navigation) await write("navigation", seedData.navigation);
  if (seedData.homepage) await write("homepage", seedData.homepage);
}

export async function seed({
  nextly,
  config,
}: {
  nextly: Nextly;
  config: Parameters<typeof postsLimitDeletesToTheirAuthor>[0];
}): Promise<SeedResult> {
  const summary: SeedSummary = {
    rolesCreated: 0,
    usersCreated: 0,
    categoriesCreated: 0,
    tagsCreated: 0,
    postsCreated: 0,
    mediaUploaded: 0,
    mediaSkipped: 0,
  };
  const warnings: string[] = [];

  // Both `seed-data.json` and `media/` ship colocated with this file.
  // We read them at runtime (not via import) so the same code path
  // works in dev (where Next.js doesn't bundle filesystem reads) and
  // in production builds (where they're copied as static assets).
  const seedDataPath = path.join(
    process.cwd(),
    "src",
    "endpoints",
    "seed",
    "seed-data.json"
  );
  if (!fs.existsSync(seedDataPath)) {
    return {
      message: "No seed-data.json found — nothing to seed.",
      summary,
      warnings,
    };
  }

  const seedData: SeedData = JSON.parse(fs.readFileSync(seedDataPath, "utf-8"));
  const seedMedia = seedData.seedMedia;

  // Schema creation is now handled by SQL migrations (boot-time auto-apply)
  console.log("  Schema already applied via migrations. Seeding content...");

  // Step 1: Upload media up front so content records can reference IDs directly.
  // Per-file failures are captured into `outcomes` for an end-of-run summary.
  console.log("  Uploading seed media...");
  const outcomes: UploadOutcome[] = [];
  // Keyed by file AND alt text: two posts may share an image, and each keeps
  // its own alt text rather than reading the first post's title as its own.
  const mediaIdByUpload = new Map<string, string>();
  const uploadKey = (filename: string, altText: string) =>
    JSON.stringify([filename, altText]);

  const uploadAndTrack = async (
    filename: string,
    altText: string
  ): Promise<void> => {
    const key = uploadKey(filename, altText);
    if (mediaIdByUpload.has(key)) return; // dedupe
    const outcome = await uploadMediaFile(nextly, filename, altText, seedMedia);
    outcomes.push(outcome);
    if ("id" in outcome) {
      mediaIdByUpload.set(key, outcome.id);
    }
  };

  // Post cover images go through the media upload path. The avatars the
  // author profiles show do too, but only for a profile that will hold one,
  // decided when the profiles are made below. The users' own `avatarUrl`
  // stays a text address (resolved below), which no page reads.
  for (const post of seedData.posts) {
    if (post.featuredImage) {
      await uploadAndTrack(post.featuredImage, post.title);
    }
  }

  // Resolve an avatarUrl to a full URL. Absolute URLs pass through; bare
  // filenames are prefixed with seedMedia.baseUrl so GitHub-hosted seed
  // assets work without uploading into the media collection.
  const resolveAvatarUrl = (raw: string | undefined): string | null => {
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return raw;
    const base = seedMedia?.baseUrl;
    if (!base) return null;
    return base.endsWith("/") ? base + raw : `${base}/${raw}`;
  };

  // Step 2a: Seed roles first so user creation can assign them.
  console.log("  Seeding roles...");
  const rolesResult = await seedRoles(nextly, {
    authorsDeleteOwnPosts: postsLimitDeletesToTheirAuthor(config),
  });
  const roleIdBySlug = rolesResult.idsBySlug;
  summary.rolesCreated = rolesResult.created;

  // Step 2b: Create content entries, linking media IDs where we have them.
  console.log("  Creating users...");
  const userIdMap: Record<string, string> = {};
  for (const user of seedData.users) {
    // Idempotency: look up by email via the dedicated users namespace.
    // `nextly.find({ collection: "users" })` routes through the dynamic
    // collections path (which only knows about user-defined collections
    // like dc_posts) and throws "schema not found"; users is a core
    // collection with its own query namespace.
    // Matched on the returned rows rather than through a query filter. The users
    // namespace forwards only pagination, `search` and the verification/password
    // flags to its service, so a `where` clause is accepted by the type and then
    // ignored — a lookup written that way returns the first arbitrary user, and
    // this loop would go on to overwrite that account's roles.
    //
    // `search` is not the alternative: it spans name, email and custom text
    // fields, so a user whose display name contains someone else's address would
    // match. Only an exact comparison identifies the account.
    const existing = await findUserByEmail(nextly, user.email);
    // Build role IDs array if seed-data declares one. Nextly's user
    // mutation service accepts `roles: string[]` in the create/update
    // payload and handles the `user_roles` join rows automatically.
    const roleSlug = user.role;
    const roleIds =
      roleSlug && roleIdBySlug[roleSlug] ? [roleIdBySlug[roleSlug]] : [];

    let userId: string;
    if (existing) {
      userId = existing.id as string;
      if (roleIds.length > 0) {
        // Re-running seed against an existing user: update roles.
        // Wrapped in try/catch so a role-assignment failure doesn't
        // block the rest of the seed.
        try {
          await nextly.users.update({
            overrideAccess: true,
            id: userId,
            data: { roles: roleIds },
          });
        } catch (err) {
          console.log(
            `  Warning: could not update role "${roleSlug}" on ${user.email}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    } else {
      const createdUser = await nextly.users.create({
        overrideAccess: true,
        email: user.email,
        password: user.password,
        data: {
          name: user.name,
          slug: user.slug,
          bio: user.bio,
          avatarUrl: resolveAvatarUrl(user.avatarUrl),
          ...(roleIds.length > 0 ? { roles: roleIds } : {}),
        },
      });
      userId = createdUser.item.id as string;
      summary.usersCreated++;
    }
    userIdMap[user.slug] = userId;
  }

  // Step 2c: one public author profile per seeded user, in the order the
  // users are listed, linked to that account. A post's byline credits the
  // profile; its `author` stays the account that owns it.
  console.log("  Creating authors...");
  const authorIdMap: Record<string, string> = {};
  for (const user of seedData.users) {
    try {
      // Found by its account first, which stays put, then by its slug, which
      // an editor may have changed since: a renamed profile is still this
      // user's, and making another would be refused by the unique account.
      const accountId = userIdMap[user.slug];
      const lookup = async (
        where: { account: { equals: string } } | { slug: { equals: string } }
      ) => {
        const result = await nextly.find({
          overrideAccess: true,
          collection: "authors",
          where,
          limit: 1,
        });
        return result.meta.total > 0 ? result.items[0] : undefined;
      };
      const found =
        (accountId
          ? await lookup({ account: { equals: accountId } })
          : undefined) ?? (await lookup({ slug: { equals: user.slug } }));
      // The avatar (a file name or an absolute address) is uploaded into the
      // media library only for a profile that will hold it: a new one, or an
      // existing one an earlier run left without (its avatar could not be
      // loaded then). A profile that has one gets nothing, so a rerun adds no
      // media.
      const avatarMissing =
        found === undefined ||
        found.avatar === undefined ||
        found.avatar === null ||
        found.avatar === "";
      let avatarId: string | undefined;
      if (user.avatarUrl && avatarMissing) {
        await uploadAndTrack(user.avatarUrl, user.name);
        avatarId = mediaIdByUpload.get(uploadKey(user.avatarUrl, user.name));
        // An avatar that could not be loaded leaves the profile without one
        // (the pages draw the author's initial); the miss is also in the
        // media warnings, and a later run tries it again.
        if (!avatarId) {
          console.log(
            `  Warning: author "${user.slug}" is left without an avatar: ${user.avatarUrl} could not be loaded.`
          );
        }
      }
      if (found) {
        authorIdMap[user.slug] = found.id as string;
        if (avatarId) {
          const rev = found._rev;
          await nextly.update({
            overrideAccess: true,
            collection: "authors",
            id: String(found.id),
            data: {
              avatar: avatarId,
              // The version the lookup read, so a change made since refuses
              // the patch rather than being overwritten by it.
              ...(typeof rev === "string"
                ? { _rev: rev }
                : { _overwrite: true }),
            },
          });
        }
        continue;
      }
      const createdAuthor = await nextly.create({
        overrideAccess: true,
        collection: "authors",
        data: {
          title: user.name,
          name: user.name,
          slug: user.slug,
          bio: user.bio,
          ...(avatarId ? { avatar: avatarId } : {}),
          ...(userIdMap[user.slug] ? { account: userIdMap[user.slug] } : {}),
        },
      });
      authorIdMap[user.slug] = createdAuthor.item.id as string;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`author "${user.slug}": ${msg}`);
    }
  }

  console.log("  Creating categories...");
  const categoryIdMap: Record<string, string> = {};
  for (const category of seedData.categories) {
    try {
      const existing = await nextly.find({
        overrideAccess: true,
        collection: "categories",
        where: { slug: { equals: category.slug } },
        limit: 1,
      });
      if (existing.meta.total > 0) {
        categoryIdMap[category.slug] = existing.items[0].id as string;
        continue;
      }
      const createdCategory = await nextly.create({
        overrideAccess: true,
        collection: "categories",
        data: {
          title: category.name,
          name: category.name,
          slug: category.slug,
          icon: category.icon,
          description: category.description,
        },
      });
      categoryIdMap[category.slug] = createdCategory.item.id as string;
      summary.categoriesCreated++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`category "${category.slug}": ${msg}`);
    }
  }

  console.log("  Creating tags...");
  const tagIdMap: Record<string, string> = {};
  for (const tag of seedData.tags ?? []) {
    try {
      const existing = await nextly.find({
        overrideAccess: true,
        collection: "tags",
        where: { slug: { equals: tag.slug } },
        limit: 1,
      });
      if (existing.meta.total > 0) {
        tagIdMap[tag.slug] = existing.items[0].id as string;
        continue;
      }
      const createdTag = await nextly.create({
        overrideAccess: true,
        collection: "tags",
        data: {
          title: tag.name,
          name: tag.name,
          slug: tag.slug,
          description: tag.description,
        },
      });
      tagIdMap[tag.slug] = createdTag.item.id as string;
      summary.tagsCreated++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`tag "${tag.slug}": ${msg}`);
    }
  }

  console.log("  Creating posts...");
  for (const post of seedData.posts) {
    try {
      const existing = await nextly.find({
        overrideAccess: true,
        collection: "posts",
        where: { slug: { equals: post.slug } },
        limit: 1,
      });

      const authorId = userIdMap[post.author];
      const bylineId = authorIdMap[post.author];
      const categoryIds = post.categories
        .map(slug => categoryIdMap[slug])
        .filter(Boolean);
      const tagIds = (post.tags ?? [])
        .map(slug => tagIdMap[slug])
        .filter(Boolean);
      const featuredImageId = post.featuredImage
        ? mediaIdByUpload.get(uploadKey(post.featuredImage, post.title))
        : undefined;

      if (existing.meta.total > 0) {
        // Post already exists — patch its categories/tags in case they
        // were lost during a prior seed run, and its byline if that run could
        // not make the author's profile, so a retry ends where a first clean
        // run does. Non-critical, so it is reported as a warning rather than
        // stopping the seed, never dropped.
        try {
          await patchSeededPost(nextly, existing.items[0], {
            categories: categoryIds,
            tags: tagIds,
            ...(bylineId ? { byline: bylineId } : {}),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(`post "${post.slug}" patch: ${msg}`);
        }
        continue;
      }

      await nextly.create({
        overrideAccess: true,
        collection: "posts",
        data: {
          title: post.title,
          slug: post.slug,
          excerpt: post.excerpt,
          content: post.content,
          author: authorId || undefined,
          byline: bylineId || undefined,
          categories: categoryIds.length > 0 ? categoryIds : undefined,
          tags: tagIds.length > 0 ? tagIds : undefined,
          featured: post.featured ?? false,
          seo: post.seo,
          publishedAt: post.publishedAt,
          status: post.status,
          ...(featuredImageId ? { featuredImage: featuredImageId } : {}),
        },
      });
      summary.postsCreated++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`post "${post.slug}": ${msg}`);
    }
  }

  await seedSingles(nextly, seedData);

  // Newsletter form: seed via the form-builder plugin. The frontend
  // NewsletterCta component submits to `form-submissions` referencing
  // this form's id. Wrapped in try/catch because the plugin's forms
  // collection may not be registered on every install path.
  console.log("  Seeding Newsletter form...");
  try {
    const existing = await nextly.find({
      overrideAccess: true,
      collection: "forms",
      where: { slug: { equals: "newsletter" } },
      limit: 1,
    });
    if (existing.meta.total === 0) {
      // Payload shape: the form-builder plugin's `forms` collection has
      // top-level `name` (required, internal), `slug` (required, unique),
      // `fields` (required, JSON array of field configs), `status`
      // (defaults to "draft" — must be "published" to accept submissions),
      // and a `settings` group for submit button text, confirmation type
      // and success message. Earlier versions of this seed used
      // `title`/`submitButtonLabel`/`confirmationMessage` at the top
      // level, which tripped the collection's NOT NULL constraint on
      // `name` with the opaque error "Missing required field: 'name'
      // cannot be empty".
      await nextly.create({
        overrideAccess: true,
        collection: "forms",
        data: {
          // `title` is auto-injected as a NOT NULL column by Nextly's
          // runtime-schema-generator for any dynamic collection that does
          // not define its own `title` field. The form-builder plugin's
          // forms collection uses `name` for the internal label, so the
          // `title` column has no corresponding field definition and must
          // be populated explicitly. Without this, the insert fails with
          // "Missing required field: 'title' cannot be empty".
          title: "Newsletter",
          name: "Newsletter",
          slug: "newsletter",
          status: "published",
          fields: [
            {
              blockType: "text",
              name: "name",
              label: "Name",
              required: false,
              width: 50,
            },
            {
              blockType: "email",
              name: "email",
              label: "Email",
              required: true,
              width: 50,
            },
          ],
          settings: {
            submitButtonText: "Subscribe",
            confirmationType: "message",
            successMessage: "Thanks for subscribing! We'll be in touch.",
          },
        },
      });
      console.log("  Newsletter form created.");
    }
  } catch (err) {
    console.log(
      `  Could not seed Newsletter form: ${err instanceof Error ? err.message : String(err)}`
    );
    console.log(
      "  Create it manually at /admin/collections/forms with slug 'newsletter'."
    );
  }

  // Step 3: Roll up media outcomes into the summary + warnings.
  const uploaded = outcomes.filter(o => "id" in o).length;
  const missed = outcomes.filter(
    (o): o is Extract<UploadOutcome, { miss: string }> => "miss" in o
  );
  summary.mediaUploaded = uploaded;
  summary.mediaSkipped = missed.length;

  for (const m of missed) {
    const detail = m.detail ? `: ${m.detail}` : "";
    warnings.push(`media "${m.miss}": ${m.reason}${detail}`);
  }

  // Console echo of the structured summary for server-side observability.
  // The dashboard SeedDemoContentCard renders the same data as stat chips.
  console.log(
    `  Demo content loaded: ${summary.postsCreated} posts, ${summary.usersCreated} users, ${summary.categoriesCreated} categories, ${summary.tagsCreated} tags. ` +
      `Media: ${uploaded}/${outcomes.length} uploaded.`
  );

  return {
    message:
      warnings.length === 0
        ? "Demo content seeded."
        : `Demo content seeded with ${warnings.length} warning${warnings.length === 1 ? "" : "s"}.`,
    summary,
    warnings,
  };
}
