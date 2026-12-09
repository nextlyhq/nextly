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
