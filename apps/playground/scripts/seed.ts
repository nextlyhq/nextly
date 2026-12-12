/**
 * Playground seed script.
 *
 * Idempotent contributor-focused seeder. Re-running is safe: each step
 * checks for existing rows and skips creates that would duplicate.
 *
 * Auto-runs from the dev wrapper (`scripts/dev-playground.mjs`) before
 * `next dev` starts. Also runnable standalone via `pnpm db:seed` for
 * manual reseeding, and called by `scripts/reset.ts` after a wipe.
 *
 * The seed exists for contributor demo only - end users scaffolding via
 * `create-nextly-app` get the blog template's seed instead, which is a
 * fuller workflow with role/permission demoing.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { blocksOf } from "@nextlyhq/plugin-page-builder";
import { getNextly, getService } from "nextly";
import { seedPermissions, seedSuperAdmin } from "nextly/database/seeders";

import { isCliEntry } from "../../../scripts/cli-entry.mjs";
import config, { pageBuilderPlugin } from "../nextly.config";
import { seedCompositionDemo, type DemoStore } from "../seed/composition-demo";
import {
  KITCHEN_SINK_DOCUMENT,
  KITCHEN_SINK_SLUG,
  KITCHEN_SINK_TITLE,
} from "../seed/kitchen-sink";
import { seedHomePage, type HomePageStore } from "../seed/home-page";
import { seedSampleForms, type SampleFormsStore } from "../seed/sample-forms";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLAYGROUND_DIR = path.resolve(HERE, "..");
const SEED_DIR = path.join(PLAYGROUND_DIR, "seed");

// Match what apps/playground/nextly.config.ts has in admin.devAutoLogin
// so the auto-login feature finds this user on the first /admin visit.
const DEV_USER = {
  email: "dev@nextly.local",
  password: "DevPassword123!",
  name: "Dev User",
};

interface SeedData {
  categories: Array<{ title: string; slug: string; description: string }>;
  tags: Array<{ title: string; slug: string; description: string }>;
  posts: Array<{
    title: string;
    slug: string;
    excerpt: string;
    categories: string[];
    tags?: string[];
    featuredImage?: string;
    publishedAt: string;
    status: string;
  }>;
}

export interface SeedResult {
  /** True when the seed exited early because content already existed. */
  skipped: boolean;
  reason?: string;
  usersCreated: number;
  categoriesCreated: number;
  tagsCreated: number;
  postsCreated: number;
  mediaUploaded: number;
  blockPagesCreated: number;
  demoPagesCreated: number;
  formsCreated: number;
  submissionsCreated: number;
}

const EMPTY_RESULT: SeedResult = {
  skipped: false,
  usersCreated: 0,
  categoriesCreated: 0,
  tagsCreated: 0,
  postsCreated: 0,
  mediaUploaded: 0,
  blockPagesCreated: 0,
  demoPagesCreated: 0,
  formsCreated: 0,
  submissionsCreated: 0,
};

async function loadSeedData(): Promise<SeedData> {
  const raw = await fs.readFile(path.join(SEED_DIR, "seed-data.json"), "utf-8");
  return JSON.parse(raw) as SeedData;
}

/**
 * The dev user `admin.devAutoLogin` signs in, and the permissions it holds,
 * when there is none yet. Exported for `seed-dev-admin.ts`, which seeds this
 * alone for a server that needs an account and no demo content.
 */
export async function ensureSuperAdmin(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Nextly instance from getNextly() has dynamic shape
  nextly: any
): Promise<{ created: number }> {
  const existing = await nextly.users.findOne({
    overrideAccess: true,
    search: DEV_USER.email,
  });
  if (existing) return { created: 0 };

  // Bootstrap permissions + super-admin via the framework's documented
  // seeder primitives. nextly.adapter is the connected DrizzleAdapter
  // exposed by the Nextly instance.
  const adapter = nextly.adapter;
  await seedPermissions(adapter, { silent: true });
  await seedSuperAdmin(adapter, {
    email: DEV_USER.email,
    password: DEV_USER.password,
    name: DEV_USER.name,
    silent: true,
  });
  return { created: 1 };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Nextly instance has dynamic shape
async function seedCategories(nextly: any, data: SeedData) {
  const idBySlug = new Map<string, string>();
  let created = 0;
  for (const c of data.categories) {
    const existing = await nextly.find({
      overrideAccess: true,
      collection: "categories",
      where: { slug: { equals: c.slug } },
      limit: 1,
    });
    if (existing.meta.total > 0) {
      idBySlug.set(c.slug, existing.items[0].id as string);
      continue;
    }
    const result = await nextly.create({
      overrideAccess: true,
      collection: "categories",
      data: c,
    });
    idBySlug.set(c.slug, result.item.id as string);
    created++;
  }
  return { idBySlug, created };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Nextly instance has dynamic shape
async function seedTags(nextly: any, data: SeedData) {
  const idBySlug = new Map<string, string>();
  let created = 0;
  for (const t of data.tags) {
    const existing = await nextly.find({
      overrideAccess: true,
      collection: "tags",
      where: { slug: { equals: t.slug } },
      limit: 1,
    });
    if (existing.meta.total > 0) {
      idBySlug.set(t.slug, existing.items[0].id as string);
      continue;
    }
    const result = await nextly.create({
      overrideAccess: true,
      collection: "tags",
      data: t,
    });
    idBySlug.set(t.slug, result.item.id as string);
    created++;
  }
  return { idBySlug, created };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Nextly instance has dynamic shape
async function seedMedia(nextly: any, filenames: string[]) {
  const idByFilename = new Map<string, string>();
  let uploaded = 0;
  for (const filename of filenames) {
    // `media` is a core collection, not a dynamic one. Use the
    // dedicated nextly.media namespace - nextly.find({ collection: "media" })
    // routes through the dynamic-collections handler which only knows
    // about user-defined collections from nextly.config.ts.
    const existing = await nextly.media.find({
      overrideAccess: true,
      search: filename,
      limit: 1,
    });
    const matched = existing.items.find(
      (m: { filename?: string }) => m.filename === filename
    );
    if (matched) {
      idByFilename.set(filename, matched.id as string);
      continue;
    }
    const buffer = await fs.readFile(path.join(SEED_DIR, "media", filename));
    const media = await nextly.media.upload({
      overrideAccess: true,
      file: {
        data: buffer,
        name: filename,
        mimetype: "image/webp",
        size: buffer.length,
      },
      altText: filename.replace(/\.[^.]+$/, "").replace(/[-_]/g, " "),
    });
    idByFilename.set(filename, media.id as string);
    uploaded++;
  }
  return { idByFilename, uploaded };
}

async function seedPosts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Nextly instance has dynamic shape
  nextly: any,
  data: SeedData,
  categoryIds: Map<string, string>,
  tagIds: Map<string, string>,
  mediaIds: Map<string, string>
) {
  let created = 0;
  for (const p of data.posts) {
    const existing = await nextly.find({
      overrideAccess: true,
      collection: "posts",
      where: { slug: { equals: p.slug } },
      limit: 1,
    });
    if (existing.meta.total > 0) continue;

    const categories = p.categories
      .map(slug => categoryIds.get(slug))
      .filter((id): id is string => Boolean(id));
    const tags = (p.tags ?? [])
      .map(slug => tagIds.get(slug))
      .filter((id): id is string => Boolean(id));
    const featuredImage = p.featuredImage
      ? mediaIds.get(p.featuredImage)
      : undefined;

    await nextly.create({
      overrideAccess: true,
      collection: "posts",
      data: {
        title: p.title,
        slug: p.slug,
        excerpt: p.excerpt,
        publishedAt: p.publishedAt,
        status: p.status,
        ...(featuredImage ? { featuredImage } : {}),
        ...(categories.length ? { categories } : {}),
        ...(tags.length ? { tags } : {}),
      },
    });
    created++;
  }
  return { created };
}

/**
 * Run the seed unconditionally. Used by reset.ts after a wipe.
 */
/**
 * The kitchen-sink page, which is the only content in this repo that renders a
 * block at all.
 *
 * Published rather than draft: the `/blocks/<slug>` route reads with the default
 * `published` scope, so a draft row 404s from a page that looks entirely correct.
 *
 * Idempotent on the SLUG, like every seeder beside it. The document is expected
 * to change as blocks gain defaults, and an existing row is left alone rather
 * than overwritten — a re-seed must not discard whatever a developer was in the
 * middle of trying on the page.
 */
/**
 * The slice of the Nextly client this seeder uses, stated rather than widened.
 *
 * The seeders around it take the instance as `any`, because they reach across
 * users, media and dynamic collections and the instance's shape is assembled at
 * boot. This one asks two questions of one collection, so the contract is small
 * enough to write down — and writing it down is what makes a change to either
 * call a type error here rather than a runtime failure during a seed.
 */
interface BlockPageStore {
  // The seed is trusted server work, and asks for it on each call.
  find(args: {
    collection: string;
    where: { slug: { equals: string } };
    limit: number;
    overrideAccess?: boolean;
  }): Promise<{ meta: { total: number } }>;
  create(args: {
    collection: string;
    data: Record<string, unknown>;
    overrideAccess?: boolean;
  }): Promise<unknown>;
}

async function seedBlockPages(nextly: BlockPageStore) {
  const existing = await nextly.find({
    overrideAccess: true,
    collection: "block-pages",
    where: { slug: { equals: KITCHEN_SINK_SLUG } },
    limit: 1,
  });
  if (existing.meta.total > 0) return { created: 0 };

  try {
    await nextly.create({
      overrideAccess: true,
      collection: "block-pages",
      data: {
        title: KITCHEN_SINK_TITLE,
        slug: KITCHEN_SINK_SLUG,
        content: KITCHEN_SINK_DOCUMENT,
        status: "published",
      },
    });
  } catch (error) {
    /*
     * The find above and this create are two operations, and `slug` carries a
     * database-level unique constraint — so two seed runs starting together can
     * both find nothing and the loser's insert is refused. Reaching that is
     * ordinary rather than exotic: booting the app runs a seed, and a
     * contributor running `db:seed` beside it is the race.
     *
     * Refused for THAT reason means the page is already there, which is the
     * outcome this function exists to reach, so it is not a failure. Pinned to
     * the code rather than swallowing everything: a bare catch here would claim
     * "already seeded" about a dropped connection or a validation error, and the
     * seed would report success having written nothing.
     *
     * Measured rather than assumed — inserting this slug twice against the dev
     * database throws `NextlyError` with `code: "DUPLICATE"` and status 409.
     */
    if (!isDuplicateRefusal(error)) throw error;
    return { created: 0 };
  }
  return { created: 1 };
}

/** Whether a create was refused because the row is already there. */
function isDuplicateRefusal(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "DUPLICATE"
  );
}

/**
 * The demo site's welcome page (`seed/composition-demo`), offered on every
 * run for the reason the kitchen-sink page is: it is keyed on slugs nothing
 * else writes and leaves an existing page alone. Its hero image is the seed's
 * own, with no words in the picture to argue with the headline, uploaded only
 * when the page is about to be made.
 */
async function seedDemoSite(nextly: DemoStore): Promise<{ created: number }> {
  return seedCompositionDemo(nextly, {
    heroImage: async () =>
      (await seedMedia(nextly, ["hero-desk.webp"])).idByFilename.get(
        "hero-desk.webp"
      ) ?? null,
    // The site's own nesting rules, from the page builder this seed started.
    nesting: blocksOf(pageBuilderPlugin).nestingSource(),
  });
}

/**
 * The sample forms and submissions (`seed/sample-forms`), offered on every run
 * for the reason the kitchen-sink page is: forms are keyed on slugs nothing
 * else writes, and submissions go only to a form that has none, so an
 * author's own test submissions are never doubled.
 */
async function seedForms(
  nextly: SampleFormsStore & {
    media: {
      upload(args: {
        file: { data: Buffer; name: string; mimetype: string; size: number };
        overrideAccess?: boolean;
      }): Promise<{ id: unknown }>;
    };
  }
) {
  return seedSampleForms(nextly, async file => {
    const media = await nextly.media.upload({
      overrideAccess: true,
      file: { ...file, size: file.data.length },
    });
    return String(media.id);
  });
}

/** The Direct API's user fields, as the seed uses them. */
interface UserFieldStore {
  // The seed is trusted server work, and asks for it on each call.
  userFields: {
    find(args?: {
      overrideAccess?: boolean;
    }): Promise<Array<{ name: string }> | { items?: Array<{ name: string }> }>;
    create(args: {
      data: { name: string; label: string; type: string };
      overrideAccess?: boolean;
    }): Promise<unknown>;
  };
}

/**
 * One custom user field, Job title, made as the user fields page makes one
 * in development: its definition, then its column in the users' extension
 * table. A fresh database gets it, so a production build of the playground
 * has a field made before it was deployed, whose values its user forms save
 * while the field itself can no longer be changed there.
 */
async function seedUserFields(nextly: UserFieldStore): Promise<void> {
  const found = await nextly.userFields.find({ overrideAccess: true });
  const fields = Array.isArray(found) ? found : (found.items ?? []);
  if (!fields.some(field => field.name === "jobTitle")) {
    try {
      await nextly.userFields.create({
        overrideAccess: true,
        data: { name: "jobTitle", label: "Job title", type: "text" },
      });
    } catch (error) {
      // A seed run beside this one made it first: the field is there, which
      // is what this run wanted, and its column is made below all the same.
      if (!isDuplicateRefusal(error)) throw error;
    }
  }
  // The column, as the admin's save makes it after the definition.
  const schema = getService("userExtSchemaService");
  await schema.reloadMergedFields();
  await schema.ensureUserExtSchema(getService("adapter").getDrizzle());
}

export async function seedForce(): Promise<SeedResult> {
  const nextly = await getNextly({ config });
  const data = await loadSeedData();

  const result: SeedResult = { ...EMPTY_RESULT };

  const adminResult = await ensureSuperAdmin(nextly);
  result.usersCreated = adminResult.created;

  await seedUserFields(nextly);

  const cats = await seedCategories(nextly, data);
  result.categoriesCreated = cats.created;

  const tagsRes = await seedTags(nextly, data);
  result.tagsCreated = tagsRes.created;

  const mediaFilenames = Array.from(
    new Set(
      data.posts
        .map(p => p.featuredImage)
        .filter((f): f is string => Boolean(f))
    )
  );
  const media = await seedMedia(nextly, mediaFilenames);
  result.mediaUploaded = media.uploaded;

  const posts = await seedPosts(
    nextly,
    data,
    cats.idBySlug,
    tagsRes.idBySlug,
    media.idByFilename
  );
  result.postsCreated = posts.created;

  // AFTER the posts, because the page's `core/collection-loop` draws them. Seeded
  // in the other order the loop renders an empty container on a fresh database,
  // which reads as a broken block rather than as an empty collection.
  const blockPages = await seedBlockPages(nextly);
  result.blockPagesCreated = blockPages.created;

  const demo = await seedDemoSite(nextly);
  result.demoPagesCreated = demo.created;

  // The Home page, set as the homepage, so `/` shows a page built in the Page
  // Builder. Left unset under the browser suite's fixtures, whose specs read
  // the Homepage Single at `/`.
  await seedHomePage(nextly as unknown as HomePageStore, {
    setAsHome: process.env.NEXTLY_E2E_STYLE_FIXTURE !== "1",
  });

  const forms = await seedForms(nextly);
  result.formsCreated = forms.formsCreated;
  result.submissionsCreated = forms.submissionsCreated;

  return result;
}

/**
 * Run the seed only when the database has no users yet. Idempotent
 * across repeated wrapper invocations.
 */
export async function seedIfEmpty(): Promise<SeedResult> {
  const nextly = await getNextly({ config });
  const existing = await nextly.users.find({ overrideAccess: true, limit: 1 });
  if (existing.meta.total > 0) {
    /*
     * The content seeders are gated on an empty database because they write
     * rows an author may since have edited or deleted, and re-creating those
     * would fight whoever owns the database.
     *
     * The kitchen-sink page is not one of those. It is keyed on a slug nothing
     * else writes and it is idempotent on that slug, so it is safe to offer to a
     * database that already has users — and gating it behind the empty check
     * meant an existing checkout never received the page at all, since a
     * contributor reaches this path on every run after their first.
     */
    const blockPages = await seedBlockPages(nextly);
    const demo = await seedDemoSite(nextly);
    const forms = await seedForms(nextly);
    return {
      ...EMPTY_RESULT,
      skipped: true,
      reason: "users-exist",
      blockPagesCreated: blockPages.created,
      demoPagesCreated: demo.created,
      formsCreated: forms.formsCreated,
      submissionsCreated: forms.submissionsCreated,
    };
  }
  return seedForce();
}

/** The skip message's note on sample forms, empty when none were added. */
function sampleFormsNote(result: SeedResult): string {
  if (result.formsCreated + result.submissionsCreated === 0) return "";
  return `, added ${result.formsCreated} sample forms and ${result.submissionsCreated} submissions`;
}

// CLI entry: `pnpm db:seed` runs seedIfEmpty. Wrapped in an async IIFE
// because tsx compiles this to CJS where top-level await isn't allowed.
if (isCliEntry(import.meta.url)) {
  void (async () => {
    try {
      const result = await seedIfEmpty();
      if (result.skipped) {
        // The page is reported separately, because the skip message otherwise
        // says nothing happened on a run that created it.
        console.log(
          `[nextly] seed skipped (${result.reason ?? "no-op"})` +
            (result.blockPagesCreated > 0
              ? `, added ${result.blockPagesCreated} block page`
              : "") +
            (result.demoPagesCreated > 0 ? ", added the welcome page" : "") +
            sampleFormsNote(result)
        );
      } else {
        console.log(
          `[nextly] seed complete: ${result.usersCreated} user, ` +
            `${result.postsCreated} posts, ${result.categoriesCreated} categories, ` +
            `${result.tagsCreated} tags, ${result.mediaUploaded} media, ` +
            `${result.blockPagesCreated} block pages, ` +
            `${result.demoPagesCreated} welcome page, ` +
            `${result.formsCreated} sample forms, ` +
            `${result.submissionsCreated} sample submissions`
        );
      }
      process.exit(0);
    } catch (err) {
      console.error(
        "[nextly] seed crashed:",
        err instanceof Error ? err.message : String(err)
      );
      if (err instanceof Error && err.stack) {
        console.error(err.stack);
      }
      process.exit(1);
    }
  })();
}
