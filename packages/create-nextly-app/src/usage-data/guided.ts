/**
 * The guided setup's usage data: each section sent as it is answered, the
 * ones left on their defaults when the review is reached, a cancel at a
 * question or at the review, and the review's row turned off. Read from the
 * run in progress, so a setup with no run behind it (a dry run, or a direct
 * call) sends nothing and shows usage data as off.
 *
 * @experimental
 */
import type { GuidedUsage } from "../prompts/guided";

import { SECTION_VALUES } from "./answers";
import { activeInstall } from "./run";

/** @experimental */
export function guidedUsage(dryRun: boolean): GuidedUsage {
  return {
    state: () =>
      activeInstall()?.state ?? {
        on: false,
        reason: dryRun ? "dry-run" : "not-started",
        personSaidNo: false,
      },
    onSection: (section, plan) =>
      activeInstall()?.section(SECTION_VALUES[section], plan),
    onReview: (sections, plan) => {
      const usage = activeInstall();
      for (const section of sections) {
        usage?.section(SECTION_VALUES[section], plan);
      }
      usage?.reach("review");
    },
    onCancel: place =>
      activeInstall()?.failed({
        step: place.at === "review" ? "review" : SECTION_VALUES[place.section],
        error_code: "cancelled",
      }),
    turnOff: () => activeInstall()?.turnOff(),
  };
}
