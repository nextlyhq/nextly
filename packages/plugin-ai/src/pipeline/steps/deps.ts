import type { AIRuntime } from "../../runtime";
import type { PipelineSite } from "../site";

/**
 * What every step is handed besides the run: the package's runtime (options,
 * roles, keys) and the site the run reads from. A step that needs more of the
 * site reads it through {@link PipelineSite}, so filling a step in changes
 * its own file and the site, never the order.
 */
export interface StepDeps {
  readonly runtime: AIRuntime;
  readonly site: PipelineSite;
}
