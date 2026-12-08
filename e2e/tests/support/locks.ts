/**
 * The named locks that keep specs sharing one piece of state off each other.
 *
 * The suite runs on one dev server, one SQLite database and one signed-in user.
 * It runs on one worker by default (`playwright.config.ts` says why), and is
 * written to run on more with `--workers=2`: two spec FILES at once
 * (`fullyParallel` is off, so a file's own tests stay in order on one worker).
 * Two specs may run side by side only when neither can change what the other
 * reads. A spec that writes a
 * piece of state listed here, or reads it as a whole (a full list, a count, an
 * exact tree), takes that piece's lock:
 *
 *   test.describe.configure({ lock: [LOCK.dashboard] });
 *
 * at the top of the file. Playwright never runs two files holding the same lock
 * name at once, across workers. A lock taken anywhere in a file holds for the
 * whole file, its hooks included.
 *
 * A READER needs the lock as much as a writer does: a spec asserting the
 * dashboard's exact cards fails when another resets the layout mid-test, and
 * nothing in that failure names the other spec. When a new spec touches one of
 * these, give it the lock. When it touches shared state not listed here, add a
 * name rather than leaving it unguarded.
 *
 * Data a test creates under a unique name and reads back only by that name
 * needs no lock.
 */
export const LOCK = {
  /**
   * The signed-in user's one dashboard layout. Writes are versioned, so a
   * concurrent write turns the next one into a conflict. The layout's scope
   * token also changes when a collection is created, because every collection
   * brings its own cards, so the specs that create collections take this too.
   */
  dashboard: "dashboard",
  /**
   * The homepage single: its layout, its edit lock and its autosave recovery
   * point. The builder and canvas specs reseed it and assert its exact tree.
   */
  homepage: "homepage",
  /**
   * The `site-style` single: the site's tokens, classes, fonts and
   * breakpoints. Its writers change what every page and every editor's device
   * buttons show; its readers assert the devices or a stored token.
   */
  siteStyle: "site-style",
  /**
   * The site's default Layout, which every page naming none is drawn inside.
   * Its writers make a Layout the default and put the previous one back.
   */
  siteDefaultLayout: "site-default-layout",
  /**
   * The site's code, which every page of the playground carries. Its writer
   * stores code and clears it again; readers assert what a page runs.
   */
  siteCode: "site-code",
  /**
   * The schema: collections created at runtime, which also write migration
   * files into the playground, and readers of the whole collection set.
   */
  schema: "schema",
  /** Users, roles and the user schema, and readers of the roles list. */
  usersRoles: "users-roles",
  /** Email templates, including core's Welcome email, and counts of them. */
  email: "email",
  /**
   * Releases. Publish now runs the release runner, which runs every overdue
   * release it finds, whichever spec left it there.
   */
  releases: "releases",
  /**
   * The playground's `review` workflow: its settings (default reviewers,
   * stage labels, which roles hold each step) and the roles holding its
   * steps. "Waiting for …" names every role that may approve, so a spec
   * signing in a reviewer changes what every other spec's notes wait for,
   * and the Settings › Workflows screen changes the rest. Every spec working
   * a workflow takes it, and its writers reset the settings under it.
   */
  reviewWorkflow: "review-workflow",
  /** The `related-links` single, written and read back exactly. */
  relatedLinks: "related-links",
  /**
   * The `site-settings` single's form, which claims the document for whoever
   * opens it. Its holders free the claim before they start (`./test`).
   */
  siteSettings: "site-settings",
  /** The `landing-page` single's form, claimed as `siteSettings` is. */
  landingPage: "landing-page",
  /**
   * The `posts` collection's one template: a collection has one, so the
   * specs that create it, give it a design and preview it with posts take
   * this.
   */
  postsTemplate: "posts-template",
  /**
   * The `entry-articles` fixture collection's one template, which the Entry
   * content specs give a design and publish.
   */
  entryArticlesTemplate: "entry-articles-template",
  /**
   * The playground's authors, kept per language: the translation queue lists
   * every author missing a language, the most recently updated first, so a
   * spec walking it from one of its own authors to the next takes this, and
   * so does every spec that writes authors, any of which can land between.
   */
  authorsLanguages: "authors-languages",
  /**
   * A second `next dev` of the playground, with the files it snapshots and
   * restores in the playground root.
   */
  ownServer: "own-server",
  /**
   * Not a piece of state: a spec that measures time or a request budget, or
   * one that boots a second dev server. Holding it keeps a stopwatch from
   * running beside a boot, and the session's request budget from being spent
   * by two such specs at once.
   */
  heavy: "heavy",
} as const;
