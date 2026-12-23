/**
 * A site for the tests of core's operations on site data, and runs of them
 * through the `local` door as the command line makes them: the real list,
 * the real door, the real boundary around the Direct API, and people who hold
 * exactly the permissions a test gives them.
 */
import type { ResolvedPerson } from "../../../cli/local-owner/person";
import type { GateAnswer } from "../../../cli/local-owner/setup-only";
import { CliError } from "../../../cli/errors/cli-error";
import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../../cli/__tests__/helpers/local-people";
import {
  giveRole,
  role,
  type Grant,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  type CreateTestNextlyOptions,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CORE_OPERATIONS } from "..";
import type { OperationDefinition } from "../../definition";
import { assembleOperationList, type OperationList } from "../../list";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../run/approval";
import { localCaller } from "../../run/local-door";
import { LOCAL_SITE } from "../../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../../run/request";
import { NO_ROWS } from "../../__tests__/run-fixtures";

/** A site with core's operations, and how to make people on it. */
export interface Site {
  readonly t: TestNextly;
  readonly list: OperationList;
  /** Ada, a super-admin: an owner. */
  readonly ada: RunCaller;
  /**
   * A person who holds exactly `grants` (`[action, resource]` pairs), as the
   * local door resolves them.
   */
  person(
    id: string,
    name: string,
    grants: readonly Grant[]
  ): Promise<RunCaller>;
}

/** The gate's answer for a person it settled. */
function gateOf(id: string, name: string): GateAnswer {
  const person: ResolvedPerson = {
    kind: "person",
    userId: id,
    email: `${id}@example.test`,
    name,
    role: "",
    chosen: false,
  };
  return { kind: "person", person };
}

/** A new site on `dialect`, with Ada, its super-admin, `options`' plugins and fixture operations. */
export async function installSite(
  dialect: TestDialect,
  options: Pick<CreateTestNextlyOptions, "plugins"> & {
    /** Fixture operations beside core's, for a test of what the boundary lets one reach. */
    operations?: readonly OperationDefinition[];
  } = {}
): Promise<Site> {
  const { operations = [], ...boot } = options;
  const t = await createTestNextly({ dialect, ...boot });
  const list = await assembleOperationList({
    core: [...CORE_OPERATIONS, ...operations],
  });
  const adapter = adapterOf(t);
  await account(t, "ada", "Ada", minute(1));
  await makeSuperAdmin(t, "ada");
  let made = 1;
  return {
    t,
    list,
    ada: localCaller(adapter, gateOf("ada", "Ada"), {}),
    async person(id, name, grants) {
      made += 1;
      await account(t, id, name, minute(made));
      await giveRole(t, id, await role(t, `${id}-role`, grants));
      return localCaller(adapter, gateOf(id, name), {});
    },
  };
}

/** A run of `operation` through the local door, as the command line makes it. */
export function runLocal(
  site: Site,
  operation: string,
  input: unknown,
  caller: RunCaller,
  extra: { dryRun?: boolean } = {}
): Promise<OperationRunOutcome> {
  return site.list.run(
    { operation, input, door: "local", caller, ...extra },
    {
      activity: NO_ROWS,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
      runs: {
        record: site.t.getService("dataRuns"),
        operations: site.list.operations,
      },
    }
  );
}

/** The stable code an outcome's error carries, as the CLI or the Direct API gave it. */
export function codeOf(outcome: OperationRunOutcome): string | undefined {
  const error: unknown = outcome.error;
  if (error instanceof CliError) return error.code;
  if (typeof error === "object" && error !== null && "code" in error) {
    return String((error as { code: unknown }).code);
  }
  return undefined;
}
