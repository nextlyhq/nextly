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

  return [
    `# ${projectName}`,
    "",
    "A site built with [Nextly](https://nextlyhq.com), the CMS that runs inside",
    "your Next.js app and keeps your content in your own database.",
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
    "## Database",
    "",
    ...databaseLines,
    "",
    "## Learn more",
    "",
    "- [Nextly docs](https://nextlyhq.com/docs)",
    "- `AGENTS.md` tells coding agents how this project is set up.",
    "",
  ].join("\n");
}
