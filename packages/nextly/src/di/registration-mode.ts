/**
 * How a registration starts the site, and the mode the current one started in.
 *
 * - `full`: as the start or command it is, with every write a start of that kind makes: in
 *   development the schema lock, the code-first sync and review state brought into line with the
 *   workflows.
 * - `plan-only`: for a dry run, which must change nothing. It serves the schema as stored, as a
 *   production start does, and makes none of those writes: no migrations at start, no schema lock,
 *   no code-first sync, no workflow follow-up. A plugin's `init` still runs; it can read the mode
 *   from its context (`ctx.startMode`) to skip writes of its own.
 *
 * @module di/registration-mode
 * @experimental
 */

import { isProductionRuntime } from "../shared/builder-refusal";

/**
 * How a registration starts the site (see the module comment).
 *
 * @experimental
 */
export type RegistrationMode = "full" | "plan-only";

/** The mode the current registration started in; `full` before any has. */
let current: RegistrationMode = "full";

/** Records the mode a registration starts in, as it begins. */
export function publishRegistrationMode(mode: RegistrationMode): void {
  current = mode;
}

/**
 * The mode the current registration started in.
 *
 * @experimental
 */
export function registrationMode(): RegistrationMode {
  return current;
}

/**
 * What a registration starts the site for:
 *
 * - `serve`: to answer requests, as a server or a serverless function does;
 * - `build`: inside `next build`, to prerender pages;
 * - `plugin-hooks`: inside a command that boots the site only to run plugin hooks
 *   (`nextly migrate`'s `onMigrate`, `nextly plugins install`), and tears it down
 *   as soon as they return.
 *
 * A plugin reads it from its context (`ctx.startPurpose`) to leave out background work that
 * only a start that goes on serving can finish.
 *
 * @experimental
 */
export type StartPurpose = "serve" | "build" | "plugin-hooks";

/** What the current registration started the site for; `serve` before any has. */
let purpose: StartPurpose = "serve";

/** Records what a registration starts the site for, as it begins. */
export function publishStartPurpose(next: StartPurpose): void {
  purpose = next;
}

/**
 * What the current registration started the site for.
 *
 * @experimental
 */
export function startPurpose(): StartPurpose {
  return purpose;
}

/** What the guards below read of a start: whether it is plan-only. */
export interface PlanOnlyMark {
  readonly planOnly: boolean;
}

/** `steps`, or none in a plan-only start, which makes no write of its own. */
export function stepsUnlessPlanOnly<T>(start: PlanOnlyMark, steps: T[]): T[] {
  return start.planOnly ? [] : steps;
}

/** Runs `step` unless the start is plan-only, which makes no write of its own. */
export async function unlessPlanOnly(
  start: PlanOnlyMark,
  step: () => Promise<unknown>
): Promise<void> {
  if (!start.planOnly) await step();
}

/**
 * The migrations at start, `run`, unless the start is plan-only, which migrates nothing whatever
 * the setting. Answers whether they applied.
 */
export async function migrateAtStart(
  start: PlanOnlyMark,
  run: () => Promise<boolean>
): Promise<boolean> {
  return start.planOnly ? false : run();
}

/**
 * Whether this start brings review state into line with the workflows it registered: a
 * development start, and a production one that applied its own migrations, as `nextly migrate`
 * would have; never a plan-only start, which changes no review state.
 */
export function followsWorkflowsAtStart(
  start: PlanOnlyMark,
  migratedAtBoot: boolean
): boolean {
  if (start.planOnly) return false;
  return !isProductionRuntime() || migratedAtBoot;
}
