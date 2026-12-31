/**
 * Every command the program registers, by what it does with the configuration. A command in none
 * of these lists fails `config-validation-every-command.test.ts`, so a new one is placed on
 * purpose: checked with the rest, or left out with its reason.
 */

/** The commands that read the app's entities, each as it is typed after `nextly`. */
export const READ_ENTITIES: ReadonlyArray<readonly string[]> = [
  ["generate:types"],
  ["migrate:check"],
  ["migrate:create", "--name", "add_notes"],
  ["migrate:status"],
  ["migrate"],
  ["migrate:baseline"],
  ["migrate:resolve", "--applied", "0001_init.sql"],
  ["migrate:fresh"],
  ["migrate:down"],
  ["db:sync"],
  ["build"],
  ["prune"],
  ["i18n:restore", "--collection", "notes"],
  ["workflow:stranded"],
  [
    "workflow:move-stranded",
    "--to",
    "draft",
    "--as",
    "a@example.com",
    "--comment",
    "why",
  ],
  ["media", "reindex-usage"],
  ["repair-columns"],
  ["generate:types", "--check"],
  ["db:sync", "--demote", "notes"],
  ["plugins", "install", "@acme/seo"],
  ["plugins", "uninstall", "@acme/seo"],
  ["ai", "test"],
  ["ai", "status"],
  ["trash", "list"],
  ["trash", "restore", "an-id"],
  ["trash", "empty"],
  ["jobs", "list"],
  ["jobs", "get", "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
  ["jobs", "cancel", "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
  ["jobs", "resume", "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
  // The media library, read and written as the person the command line acts as.
  ["media", "list"],
  ["media", "get", "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
  ["media", "upload", "photo.jpg"],
  ["media", "delete", "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
  // Content, read as the person the command line acts as.
  ["content", "list", "--collection", "posts"],
  [
    "content",
    "get",
    "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39",
    "--collection",
    "posts",
  ],
  ["content", "describe", "--collection", "posts"],
  ["content", "create", "--collection", "posts", "--data", '{"fields":{}}'],
  [
    "content",
    "update",
    "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39",
    "--collection",
    "posts",
    "--data",
    '{"fields":{}}',
  ],
  // Review state, read as the same person.
  ["workflows", "get", "--collection", "posts"],
  [
    "workflows",
    "status",
    "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39",
    "--collection",
    "posts",
  ],
  ["workflows", "waiting"],
];

/**
 * The commands that load the configuration for something other than its entities, such as its
 * plugins, its database schema or its password rule. Each refuses an invalid one alike, and goes
 * on with the defaults where there is none.
 */
export const LOAD_CONFIGURATION: ReadonlyArray<readonly string[]> = [
  ["commands"],
  ["info"],
  ["generate:manifest"],
  ["migrate:field-groups"],
  ["users:clear-plaintext-passwords"],
  ["users:create-admin", "--email", "a@example.com", "--name", "Ada"],
  ["users", "create", "--role", "admin", "--email", "a@example.com"],
  ["users", "create-admin", "--email", "a@example.com"],
  ["webhooks:prune"],
  ["setup-token"],
  ["setup", "token"],
  ["permissions:cleanup"],
  ["media", "orphans"],
  ["media", "remove-sizes"],
  ["media", "make-thumbnails"],
  ["media", "move-uploads"],
  ["plugins", "list"],
  ["plugins", "info", "@acme/seo"],
  ["plugins", "search"],
  ["whoami"],
  // On this machine it serves the site's tools from the app's entities, so it reads them first.
  ["mcp"],
  // Its rules name the plugins' commands too, so it reads the plugins first.
  ["agents", "setup", "--tools", "claude-code", "--dry-run"],
];

/** The commands the check is not asked of, each with why. */
export const NOT_CHECKED: ReadonlyMap<string, string> = new Map([
  ["init", "writes a project's first configuration"],
  [
    "completion",
    "prints a script from Nextly's own command list, reading no configuration",
  ],
  ["generate:widget", "writes a widget's files, reading no configuration"],
  ["generate:schema", "a placeholder that does nothing"],
  ["events report", "reads the event tables alone"],
  ["events abandon", "writes the event tables alone"],
  ["i18n:convert-zoned-dates", "reads what the database records alone"],
  ["upgrade", "runs other commands, each checked as itself"],
  [
    "codemods run",
    "reads the project's source files, reading no configuration",
  ],
  ["add", "edits the configuration, and loads it once edited"],
  ["plugins add", "edits the configuration, and loads it once edited"],
  [
    "ai setup",
    "runs plugins add where the project has no AI package, which checks it, then loads it as ai status does",
  ],
  [
    "plugins update",
    "reads the project's packages, then runs plugins add, which checks it",
  ],
  [
    "sites add",
    "the project's saved-sites file and the site's discovery document alone",
  ],
  ["sites list", "the project's saved-sites file alone"],
  ["sites remove", "the project's saved-sites file alone"],
  ["telemetry status", "this machine's telemetry setting alone"],
  ["telemetry enable", "this machine's telemetry setting alone"],
  ["telemetry disable", "this machine's telemetry setting alone"],
  ["telemetry reset", "this machine's telemetry setting alone"],
  [
    "approvals list",
    "runs only through a saved site's command door, refused without one before anything is read",
  ],
  [
    "approvals get",
    "runs only through a saved site's command door, refused without one before anything is read",
  ],
  [
    "approvals reject",
    "runs only through a saved site's command door, refused without one before anything is read",
  ],
  [
    "api-keys request",
    "runs only through a saved site's command door, refused without one before anything is read",
  ],
  ["login", "this machine's sign-in to a site alone"],
  ["logout", "this machine's sign-in to a site alone"],
  [
    "plan run",
    "runs only through a saved site's command door, refused without one before anything is read",
  ],
]);
