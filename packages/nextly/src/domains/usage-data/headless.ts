/**
 * The site's usage-data switch when its first administrator is made headless
 * (`nextly users create --role admin`), where no screen shows the switch.
 *
 * It starts off where a person said no: for the installer run that made the
 * project (its answer in the project's environment) or for the machine the
 * command runs on (the machine's saved "off", `DO_NOT_TRACK` or
 * `NEXTLY_TELEMETRY_DISABLED`). An "off" that came only from CI or a deploy
 * build is not a person's answer, so it leaves the switch on. Which of those
 * rules is a person's "no" is the usage-data package's own answer, so this
 * and the CLI's own usage data can never disagree about it.
 *
 * The answer is only where the switch starts: it is stored as a plain value
 * the site's Settings can change, never as a lock.
 *
 * The usage-data package is loaded only when the answer is asked, never with
 * this module.
 *
 * @module domains/usage-data/headless
 * @experimental
 */

import type { MetaService } from "../meta/services/meta-service";

import { keepMilestoneBaseline, recordMilestone } from "./milestones";
import { usageSwitchStart } from "./switch";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Where the switch starts for a first administrator made headless: off where
 * the installer wrote the person's "no" into the project's environment, or
 * where the usage-data package's guard finds a person's "no" on this machine;
 * on otherwise. `machineEnabled` is the machine's saved setting, read from
 * this machine's Nextly settings when not given.
 *
 * @experimental
 */
export async function headlessUsageStart(input: {
  env: Env;
  machineEnabled?: boolean;
}): Promise<boolean> {
  if (!usageSwitchStart(input.env)) return false;
  const { readMachineUsage, resolveToolsUsage } = await import(
    "@nextlyhq/telemetry"
  );
  const machineEnabled = input.machineEnabled ?? readMachineUsage().enabled;
  return !resolveToolsUsage({ env: input.env, machineEnabled }).personSaidNo;
}

/**
 * Record the first administrator made headless as a milestone, once its
 * account is made: `waiting` while the switch was stored on, for the site to
 * send from its own server after its next request (as `not_asked`, since no
 * screen asked), with who ran the command; `not-sent` while it was stored
 * off, or where the command ran as a test run, never to be sent. The command itself sends nothing: what decides
 * whether the site shares (its server's variables, whether it is held) is
 * the site's to read when it runs.
 *
 * Records nothing where the milestone is in the record already. Where the
 * record has not been started (no start or `nextly migrate` has run on this
 * database yet), it is started first as a new site's, with nothing passed:
 * the site is getting its first administrator now.
 *
 * @experimental
 */
export async function recordHeadlessFirstAdmin(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">,
  input: { enabled: boolean; env: Env; now?: Date }
): Promise<void> {
  const now = input.now ?? new Date();
  const at = now.toISOString();
  await keepMilestoneBaseline(meta, () => Promise.resolve([]), now);
  const { detectAgent, siteTestRun } = await import("@nextlyhq/telemetry");
  // Made by a test run (a test runner, or `CI`): never to be sent, as the
  // site's own test runs never send. Recorded, so the site does not take it
  // for a milestone still ahead of it.
  if (!input.enabled || siteTestRun(input.env) !== null) {
    await recordMilestone(meta, "admin_first_opened", {
      at,
      outcome: "not-sent",
    });
    return;
  }
  const by = detectAgent(input.env);
  await recordMilestone(meta, "admin_first_opened", {
    at,
    outcome: "waiting",
    runBy: by.run_by,
    ...(by.agent ? { agent: by.agent } : {}),
  });
}
