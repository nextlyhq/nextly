/**
 * The README a new app project starts with.
 *
 * The base template's own README describes the template to the people who
 * maintain it, so it is never copied into a project. This one is written for
 * the person who made the project instead: how to start it with the package
 * manager that installed it, where its database is, and where to read more.
 *
 * @module generators/readme
 */
import { DATABASE_LABELS } from "../prompts/database";
import type { DatabaseConfig, PackageManager } from "../types";
import { scriptRunner } from "../utils/package-manager-commands";

/** What the README is written from. */
export interface ProjectReadmeInput {
  projectName: string;
  packageManager: PackageManager;
  database: DatabaseConfig;
}

/** The text of a new app project's `README.md`. */
export function generateProjectReadme({
  projectName,
  packageManager,
  database,
}: ProjectReadmeInput): string {
  const label = DATABASE_LABELS[database.type].label;
  // A SQLite file is created by the first run; a server database must be
  // reachable at the address in `.env` before it.
  const databaseLines =
    database.type === "sqlite"
      ? [
          `${label}, stored in \`./data/nextly.db\`. It is created on the first run.`,
        ]
      : [
          `${label}. Set \`DATABASE_URL\` in \`.env\` to your ${label} connection`,
          "string, and make sure the server is running before you start the site.",
        ];

  // Every line is about this project: how to run it, where its content model
  // and database are, and what is left to do. The page builder line applies
  // only when the project has the plugin, so it says so rather than assuming.
  return [
    `# ${projectName}`,
    "",
    "A Next.js site with [Nextly](https://nextlyhq.com), an open-source Next.js",
    "CMS that runs inside this app and keeps its content in your own database.",
    "",
    "## Start",
    "",
    "```bash",
    `${scriptRunner(packageManager)} dev`,
    "```",
    "",
    "Open http://localhost:3000/admin/setup to create your admin account. Your",
    "site is at http://localhost:3000.",
    "",
    "## Where things are",
    "",
    "- `nextly.config.ts` defines the content types. You can also create them in",
    "  the admin while you develop.",
    "- `.env` holds the database connection and the generated secret. Keep it out",
    "  of git.",
    "- With the page builder (the Website start adds it), your pages are served by",
    "  `src/app/(frontend)/[[...slug]]/page.tsx`, the route it adds:",
    "  https://nextlyhq.com/docs/page-builder#render-the-pages",
    "",
    "## Database",
    "",
    ...databaseLines,
    "",
    "## Learn more",
    "",
    "- [Nextly docs](https://nextlyhq.com/docs)",
    "- [Deploy your site](https://nextlyhq.com/docs/guides/deployment)",
    "- `AGENTS.md` tells coding agents how this project is set up.",
    "",
  ].join("\n");
}
