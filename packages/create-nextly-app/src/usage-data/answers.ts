/**
 * The installer's answers as the usage-data catalog spells them. The plan
 * and the catalog name the same choices differently (`postgres` and
 * `postgresql`, `page-builder` and `page_builder`), so each plan value is
 * mapped here, once, by a table the compiler holds complete: a value added
 * to the plan without a catalog value fails the build. Only fixed choices
 * are ever read: never the project name, a language's name, a connection
 * string or anything typed.
 *
 * @experimental
 */
import type {
  CODING_TOOLS as CATALOG_CODING_TOOLS,
  DATABASES as CATALOG_DATABASES,
  FEATURES as CATALOG_FEATURES,
  HOSTS as CATALOG_HOSTS,
  INSTALL_SECTIONS,
  UsageEventProperties,
} from "@nextlyhq/telemetry";

import type {
  CodingTool,
  Feature,
  Host,
  PlanDatabase,
  SetupPlan,
} from "../plan/values";
import type { FlowSection } from "../prompts/flow";

/** One of the installer's sections, as `install_step` names it. */
export type InstallSection = (typeof INSTALL_SECTIONS)[number];

/** Where the site will run. */
export const HOST_VALUES: Readonly<
  Record<Host, (typeof CATALOG_HOSTS)[number]>
> = {
  unsure: "not_sure",
  vercel: "vercel",
  server: "own_server",
};

/** The database. */
export const DATABASE_VALUES: Readonly<
  Record<PlanDatabase, (typeof CATALOG_DATABASES)[number]>
> = {
  sqlite: "sqlite",
  postgres: "postgresql",
  mysql: "mysql",
};

/** A feature ticked. "More than one language" is sent; the languages never are. */
export const FEATURE_VALUES: Readonly<
  Record<Feature, (typeof CATALOG_FEATURES)[number]>
> = {
  "page-builder": "page_builder",
  seo: "seo",
  forms: "forms",
  languages: "languages",
};

/** A coding tool chosen. */
export const CODING_TOOL_VALUES: Readonly<
  Record<CodingTool, (typeof CATALOG_CODING_TOOLS)[number]>
> = {
  "claude-code": "claude_code",
  cursor: "cursor",
  codex: "codex",
};

/** The guided setup's sections, by the name the catalog gives each. */
export const SECTION_VALUES: Readonly<Record<FlowSection, InstallSection>> = {
  Project: "project",
  "Hosting and data": "hosting_and_data",
  Features: "features",
  "Coding tools": "coding_tools",
};

/** The sections a plan answers, in order: a Plugin has no hosting or features. */
export function sectionsOf(plan: SetupPlan): InstallSection[] {
  return plan.start === "plugin"
    ? ["project", "coding_tools"]
    : ["project", "hosting_and_data", "features", "coding_tools"];
}

type StepProperties = UsageEventProperties<"install_step">;
type Answers = Omit<StepProperties, "section" | "install_id">;

/** One section's answer, as fixed choices only. */
export function sectionAnswers(
  section: InstallSection,
  plan: SetupPlan
): Answers {
  switch (section) {
    case "project":
      return { start: plan.start };
    case "hosting_and_data":
      return plan.start === "plugin"
        ? {}
        : { host: HOST_VALUES[plan.host], database: DATABASE_VALUES[plan.db] };
    case "features":
      return plan.start === "plugin"
        ? {}
        : { features: plan.features.map(feature => FEATURE_VALUES[feature]) };
    case "coding_tools":
      return {
        coding_tools: plan.agents.map(tool => CODING_TOOL_VALUES[tool]),
      };
  }
}

/** Every answer a plan holds, for the event that closes a finished install. */
export function planAnswers(plan: SetupPlan): Answers {
  return Object.assign(
    {},
    ...sectionsOf(plan).map(section => sectionAnswers(section, plan))
  ) as Answers;
}
