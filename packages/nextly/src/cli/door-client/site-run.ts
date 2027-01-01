/**
 * Running a command on a saved site, through its command door.
 *
 * Before anything is sent for the command, in this order:
 * 1. the saved site, by its name, from the project's `nextly.sites.json`;
 * 2. its discovery document: the site must be reachable, its AI access on
 *    (else "AI access is off on <site>…", and nothing else is tried, the
 *    database least of all), and it must speak a protocol version this
 *    command line does;
 * 3. that its door offers the operation, else "needs Nextly <version> or
 *    later on <site>";
 * 4. the credential the run uses, from this machine's sign-in to the site,
 *    renewed when due (`credentialFor`), else "not signed in", naming
 *    `nextly login <name>`;
 * 5. who the door takes that credential to be (`GET {api}/command/caller`),
 *    and the site's environment, held state and schema version from the same
 *    answer, for the run's target line, `● STAGING <host> · as <person>`
 *    (`HELD` after the environment while the site is held). A site that
 *    answers without them (an older Nextly) still runs, and the line says
 *    `● LIVE <host> · as <person>`, naming no environment it was not told.
 *
 * Only then is the operation sent. Every call names the protocol version, and
 * goes through the command line's one way to call a site (`callSite`). No
 * token is ever printed or put in an error; every text from the site that
 * reaches the terminal is made safe to print first.
 *
 * @module cli/door-client/site-run
 * @experimental
 */
import { z } from "zod";

import type { DiscoveryDocument } from "../../api/command-door/discovery/document";
import { POLICY_REFUSAL_CODES } from "../../domains/agent-access/policy/policy";
import { SITE_ENVIRONMENTS } from "../../domains/environments/environments";
import type { PublicData } from "../../errors/public-data";
import { RISK_LEVELS } from "../../operations/definition";
import { getCoreVersion } from "../../plugins/core-version";
import { DATA_RUN_STATES } from "../../schemas/data-runs/types";
import { freshSignIn } from "../commands/login-renew";
import {
  callSite,
  siteMessage,
  terminalText,
  type SiteAnswer,
  type SiteFetch,
} from "../commands/login-site";
import {
  SITES_FILE,
  siteCallFailed,
  siteNotSignedIn,
  siteOperationNotOffered,
  siteSignInElsewhere,
} from "../errors/areas/sites";
import { CliError } from "../errors/cli-error";
import { contentRefusalOf } from "../errors/from-thrown";
import { CLI_ERROR_CODES, type CliErrorCode } from "../errors/registry";
import { sharedNameIn } from "../errors/shared-name";
import {
  openSignInStore,
  type SignInStore,
  type StoredSignIn,
} from "../keychain";
import { settingsFolder } from "../local-settings";
import { targetLine, type ShownSiteState } from "../render/environment-mark";
import { agentIn } from "../render/terminal";
import { savedSiteNamed, type SavedSite } from "../saved-sites";

import { agentLabel } from "./agent-label";
import {
  askForPass,
  keepAgentPass,
  keptPassFor,
  withAgentPass,
} from "./agent-pass";
import { doorHeaders, readDiscovery, realFetch } from "./discovery";

/** What a run on a saved site reaches, replaceable in a test. */
export interface SiteDoorDeps {
  /** The project whose `nextly.sites.json` names the site. */
  projectFolder: string;
  fetch: SiteFetch;
  /** The person's settings folder, where a renewal takes its lock. */
  settingsFolder: string;
  /** This machine's sign-ins: the system keychain, or the private file. */
  openStore: () => Promise<{ store: SignInStore; warning: string | null }>;
  now: () => number;
  /** Who runs the command: the person, or an agent (`SiteRunner`). */
  runner: () => Promise<SiteRunner>;
}

/**
 * Who runs a command on a saved site. A person only at a terminal with no coding agent found
 * running the command line; otherwise an agent, by the name its detection gives it (`none` where
 * no terminal is attached and no agent is found), with the label its pass is asked for under.
 *
 * @experimental
 */
export type SiteRunner =
  | { kind: "person" }
  | { kind: "agent"; agent: string; label: string };

/** Who runs this process's command, from its environment and its standard input. */
async function thisRunner(): Promise<SiteRunner> {
  const agent = await agentIn(process.env);
  if (agent === null && process.stdin.isTTY === true) return { kind: "person" };
  return { kind: "agent", agent: agent ?? "none", label: agentLabel(agent) };
}

/**
 * The outside world as a real run meets it, for the project in
 * `projectFolder`.
 *
 * @experimental
 */
export function realSiteDoorDeps(projectFolder: string): SiteDoorDeps {
  return {
    projectFolder,
    fetch: realFetch,
    settingsFolder: settingsFolder(),
    openStore: () =>
      openSignInStore({ settingsFolder: settingsFolder(), projectFolder }),
    now: Date.now,
    runner: thisRunner,
  };
}

/**
 * Who the door takes a run's credential to be, and what the site says of
 * itself. The site's three are optional, so an older site's answer still
 * reads, and each is read on its own: a value this command line does not
 * know (an environment a newer site adds) is taken as not said, rather than
 * refusing the whole answer.
 */
const CallerSchema = z.object({
  person: z.object({
    id: z.string().max(200),
    name: z.string().min(1).max(320),
  }),
  credential: z.string().max(32),
  agent: z.string().max(200).nullable(),
  environment: z.enum(SITE_ENVIRONMENTS).optional().catch(undefined),
  held: z.boolean().optional().catch(undefined),
  schemaVersion: z.string().max(200).nullable().optional().catch(undefined),
});

/**
 * Who a run acts as on the site: the person, and the agent acting for them
 * where the credential is an agent pass. Each name is the site's own text,
 * made safe to print.
 *
 * @experimental
 */
export interface SiteCaller {
  readonly person: string;
  readonly agent: string | null;
}

/**
 * What a site says of itself in the caller answer: its environment, whether
 * it is held, and its schema version, each null where it did not say (a site
 * on an older Nextly says none of them). Never filled in from anything else,
 * the saved site's expected environment least of all.
 *
 * @experimental
 */
export interface SiteReport extends ShownSiteState {
  readonly schemaVersion: string | null;
}

/**
 * A saved site, ready to take a run: what it is, what it offers, the
 * credential the run sends, who that credential acts as, and what the site
 * says of itself. The token is kept here only to send.
 *
 * @experimental
 */
export interface ReachedSite {
  readonly saved: SavedSite;
  readonly discovery: DiscoveryDocument;
  readonly caller: SiteCaller;
  readonly report: SiteReport;
  readonly token: string;
}

/** `address` as an origin (scheme, host and port), or null where it is not one. */
function originOf(address: string): string | null {
  try {
    const origin = new URL(address).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/**
 * This machine's sign-in to `saved`, or null where it keeps none. Looked for
 * under the site's sign-in issuer, then under its address, and taken only
 * where it was made at the very origin the run will send it to: the saved
 * list is a shared file, and an entry pairing one site's issuer with
 * another's address must never send the first site's token to the second.
 *
 * @throws CliError `SITE_SIGN_IN_ELSEWHERE` where a sign-in is kept for the
 *   site's issuer, but was made at another origin than its address.
 */
async function signInTo(
  store: SignInStore,
  saved: SavedSite
): Promise<StoredSignIn | null> {
  const destination = originOf(saved.url);
  const kept = [await store.read(saved.issuer)];
  if (saved.url !== saved.issuer) kept.push(await store.read(saved.url));
  const found = kept.filter(
    (signIn): signIn is StoredSignIn => signIn !== null
  );
  const here = found.find(
    signIn => destination !== null && originOf(signIn.site) === destination
  );
  if (here !== undefined) return here;
  const elsewhere = found[0];
  if (elsewhere !== undefined) {
    throw siteSignInElsewhere(
      saved.name,
      saved.url,
      originOf(elsewhere.site) ?? elsewhere.site
    );
  }
  return null;
}

/**
 * The credential a run on `saved` sends, and, where it is a kept agent pass, how to replace it
 * once should the site refuse it (a pass revoked since it was kept).
 */
interface RunCredential {
  token: string;
  replacePass?: () => Promise<string>;
}

/**
 * The credential a run on `saved` sends. The one place it is chosen:
 * - a person at a terminal sends their own sign-in, renewed when due;
 * - an agent, or a run with no terminal attached, sends an agent pass made from that sign-in:
 *   the one kept for the agent while it has time left, so its runs are one session, or a new one
 *   asked of the site and kept. The sign-in's own token goes only to the pass's route.
 */
async function credentialFor(
  saved: SavedSite,
  deps: SiteDoorDeps
): Promise<RunCredential> {
  const { store } = await deps.openStore();
  const signIn = await signedInTo(saved, store, deps);
  const runner = await deps.runner();
  if (runner.kind === "person") return { token: signIn.accessToken };
  const asked = async (from: StoredSignIn): Promise<string> => {
    const answer = await askForPass(
      deps.fetch,
      saved.url,
      from.accessToken,
      runner.label,
      {}
    );
    if (answer.kind === "unreachable") {
      throw siteCallFailed(saved.url, null, { code: null, message: null });
    }
    if (answer.kind === "refused") throw doorRefusal(saved, answer.answer);
    await keepAgentPass(
      store,
      deps.settingsFolder,
      from,
      runner.agent,
      answer.pass,
      deps.now()
    );
    return answer.pass.accessToken;
  };
  const kept = keptPassFor(signIn, runner.agent, deps.now());
  if (kept === undefined) return { token: await asked(signIn) };
  return {
    token: kept.accessToken,
    replacePass: () =>
      asked(withAgentPass(signIn, runner.agent, undefined, deps.now())),
  };
}

/**
 * The access token of the person's own sign-in to `saved`, renewed when due: for a call made
 * long after the run reached the site, such as following a held run's request for up to its
 * hour, past the token's own life.
 *
 * @experimental
 */
export async function personTokenFor(
  saved: SavedSite,
  deps: SiteDoorDeps
): Promise<string> {
  const { store } = await deps.openStore();
  return (await signedInTo(saved, store, deps)).accessToken;
}

/** The person's sign-in to `saved`, renewed when due, or the refusal saying why there is none. */
async function signedInTo(
  saved: SavedSite,
  store: SignInStore,
  deps: SiteDoorDeps
): Promise<StoredSignIn> {
  const stored = await signInTo(store, saved);
  if (stored === null) throw siteNotSignedIn(saved.name, saved.url, false);
  const fresh = await freshSignIn(stored, {
    store,
    settingsFolder: deps.settingsFolder,
    fetch: deps.fetch,
    now: deps.now,
  });
  switch (fresh.kind) {
    case "fresh":
      return fresh.signIn;
    case "ended":
      throw siteNotSignedIn(saved.name, saved.url, true);
    case "unreachable":
      throw siteCallFailed(saved.url, null, { code: null, message: null });
    case "refused":
      throw siteCallFailed(saved.url, fresh.status, {
        code: null,
        message: "The sign-in could not be renewed.",
      });
  }
}

/** Whether a site's error says that the run ended as refused (`RunRefusedPublicData`). */
function saysRunRefused(answer: SiteAnswer): boolean {
  const data = errorDataOf(answer) as
    | { runRefused?: unknown }
    | null
    | undefined;
  return data?.runRefused === true;
}

/** How many problems of one answer are shown, and how long a text of one may be. */
const PROBLEMS_SHOWN = 50;
const LONGEST_PROBLEM_TEXT = 500;

const ProblemText = z
  .string()
  .transform(text => terminalText(text).slice(0, LONGEST_PROBLEM_TEXT));

/** What a site's error may say of a content save it refused, each text made safe to print. */
const ContentRefusalSchema = z.object({
  errors: z
    .array(
      z.object({
        path: ProblemText,
        code: ProblemText,
        message: ProblemText,
        needs: ProblemText.optional(),
      })
    )
    .transform(errors => errors.slice(0, PROBLEMS_SHOWN))
    .optional(),
  draftRefusal: z
    .enum(["open-in-admin", "would-go-live", "not-allowed", "for-a-person"])
    .optional(),
  currentVersion: ProblemText.optional(),
  changedBy: z
    .object({
      kind: z.enum([
        "person",
        "apiKey",
        "release",
        "agent",
        "principal",
        "system",
      ]),
      name: ProblemText.nullable(),
    })
    .optional(),
  changedAt: ProblemText.optional(),
});

/** What the site said of a content save it refused, in the form an error's data has. */
function contentRefusalData(answer: SiteAnswer): PublicData | undefined {
  const { data } = ContentRefusalSchema.safeParse(errorDataOf(answer) ?? {});
  if (data?.errors !== undefined) return { errors: data.errors };
  if (data?.draftRefusal !== undefined) {
    return { draftRefusal: data.draftRefusal };
  }
  const { currentVersion, changedBy, changedAt } = data ?? {};
  // An agent is told who changed it and when, and not which version it has now.
  if (
    currentVersion !== undefined ||
    changedBy !== undefined ||
    changedAt !== undefined
  ) {
    return {
      ...(currentVersion === undefined ? {} : { currentVersion }),
      ...(changedBy === undefined ? {} : { changedBy }),
      ...(changedAt === undefined ? {} : { changedAt }),
    };
  }
  return undefined;
}

/** The code of the error a site's answer carries, or null where it carries none. */
function errorCodeOf(answer: SiteAnswer): string | null {
  const error = answer.body.error;
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** The data of the error a site's answer carries, as it came. */
function errorDataOf(answer: SiteAnswer): unknown {
  const error = answer.body.error;
  return typeof error === "object" && error !== null
    ? (error as { data?: unknown }).data
    : undefined;
}

/**
 * The refusal of an answer from the site's door that is not a run's: a
 * sign-in the site no longer takes, an error naming one of the command
 * line's own codes, read as that code, a content save it refused, read as on
 * this machine, or any other error, named as the site's with its own code and
 * message. A 404 here is the site's own (an
 * entry the operation could not find): only the discovery document's 404
 * says the door is shut (`readDiscovery`).
 *
 * @internal
 */
export function doorRefusal(saved: SavedSite, answer: SiteAnswer): CliError {
  if (answer.status === 401) {
    return siteNotSignedIn(saved.name, saved.url, true);
  }
  const code = errorCodeOf(answer);
  const message = siteMessage(answer);
  const runRefused = saysRunRefused(answer);
  const refusedSave =
    code === null
      ? undefined
      : contentRefusalOf(
          {
            code,
            publicMessage: message ?? "",
            publicData: contentRefusalData(answer),
          },
          { status: answer.status, ...(runRefused ? { runRefused } : {}) }
        );
  if (refusedSave !== undefined) return refusedSave;
  if (code !== null && Object.hasOwn(CLI_ERROR_CODES, code)) {
    const known = code as CliErrorCode;
    return new CliError(known, {
      what: message ?? CLI_ERROR_CODES[known].cause,
      why: CLI_ERROR_CODES[known].cause,
      next: "Do what the site's message says, then run the command again.",
      context: { status: answer.status },
    });
  }
  return siteCallFailed(saved.url, answer.status, {
    code: code === null ? null : terminalText(code).slice(0, 64),
    message,
    runRefused,
    data: sharedNameIn(errorDataOf(answer), terminalText),
  });
}

/**
 * Who the door takes `token` to be, and what the site says of itself, or null where it takes the
 * token for no one (401).
 */
async function callerOrRefused(
  saved: SavedSite,
  token: string,
  deps: SiteDoorDeps
): Promise<{ caller: SiteCaller; report: SiteReport } | null> {
  const answer = await callSite(deps.fetch, saved.url, "/command/caller", {
    method: "GET",
    bearer: token,
    headers: doorHeaders(),
  });
  if (answer === null) {
    throw siteCallFailed(saved.url, null, { code: null, message: null });
  }
  if (answer.status === 401) return null;
  if (answer.status !== 200) throw doorRefusal(saved, answer);
  const parsed = CallerSchema.safeParse(answer.body);
  if (!parsed.success) {
    throw siteCallFailed(saved.url, answer.status, {
      code: null,
      message: "It did not say who the sign-in acts for.",
    });
  }
  const { agent, environment, held, schemaVersion } = parsed.data;
  return {
    caller: {
      person: terminalText(parsed.data.person.name),
      agent: agent === null ? null : terminalText(agent),
    },
    report: {
      environment: environment ?? null,
      held: held ?? null,
      schemaVersion:
        schemaVersion === undefined || schemaVersion === null
          ? null
          : terminalText(schemaVersion),
    },
  };
}

/**
 * The saved site `name`, reached and ready to take a run of `operation`
 * (none for a call that runs nothing, such as `whoami`), or the refusal that
 * says why not, before anything is sent for the run.
 *
 * @experimental
 */
export function reachSite(
  name: string,
  deps: SiteDoorDeps,
  operation?: { readonly id: string; readonly command: readonly string[] }
): Promise<ReachedSite> {
  return reachSiteChecked(name, deps, (discovery, saved) => {
    if (
      operation !== undefined &&
      !discovery.operations.some(offered => offered.id === operation.id)
    ) {
      throw siteOperationNotOffered(
        operation.command,
        saved.url,
        getCoreVersion()
      );
    }
  });
}

/**
 * What a run checks of a saved site's discovery document before anything else is asked of the
 * site: no credential is read, renewed or asked for, and nothing is sent for the run, until it
 * passes. It throws the refusal that ends the run there.
 *
 * @experimental
 */
export type DiscoveryCheck = (
  discovery: DiscoveryDocument,
  saved: SavedSite
) => void;

/**
 * The saved site `name`, reached and ready to take a run once `check` passes on its discovery
 * document (`reachSite`'s steps, with `check` as step 3), or the refusal that says why not, before
 * anything is sent for the run. For a run that checks more than one operation, such as a plan.
 *
 * @experimental
 */
export async function reachSiteChecked(
  name: string,
  deps: SiteDoorDeps,
  check: DiscoveryCheck
): Promise<ReachedSite> {
  const saved = await savedSiteNamed(name, deps.projectFolder);
  // A door shut (AI access Off) ends the run here: nothing else is tried.
  const discovery = await readDiscovery(saved.url, deps.fetch);
  check(discovery, saved);
  const credential = await credentialFor(saved, deps);
  let token = credential.token;
  let answered = await callerOrRefused(saved, token, deps);
  // A kept pass the site no longer takes (revoked since it was kept) is replaced once.
  if (answered === null && credential.replacePass !== undefined) {
    token = await credential.replacePass();
    answered = await callerOrRefused(saved, token, deps);
  }
  if (answered === null) throw siteNotSignedIn(saved.name, saved.url, true);
  const { caller, report } = answered;
  return { saved, discovery, caller, report, token };
}

/**
 * The run's target line: `● STAGING <host> · as <person>`, or
 * `● STAGING <host> · <agent>, for <person>` with an agent pass, `HELD`
 * after the environment while the site is held, and `LIVE` in its place for
 * a site that does not say its environment. The environment's words in their
 * colour where `color` is on; the site's own text (its host, the names) is
 * never coloured.
 *
 * @experimental
 */
export function liveLine(
  site: Pick<ReachedSite, "saved" | "caller" | "report">,
  color = false
): string {
  const host = new URL(site.saved.url).host;
  const who =
    site.caller.agent === null
      ? `as ${site.caller.person}`
      : `${site.caller.agent}, for ${site.caller.person}`;
  return targetLine(`${host} · ${who}`, site.report, {
    color,
    unknown: "LIVE",
  });
}

/**
 * What a run on `site` says where the site's environment is not the one the
 * project saved it with: both, that the site's own is the one used, and how
 * to update the saved entry. Nothing where they agree, or where either is
 * not known.
 *
 * @experimental
 */
export function savedEnvironmentNotice(
  site: Pick<ReachedSite, "saved" | "report">
): string[] {
  const saved = site.saved.env;
  const reported = site.report.environment;
  if (saved === undefined || reported === null || saved === reported) {
    return [];
  }
  const { name, url } = site.saved;
  return [
    `  The site says it is ${reported}; ${SITES_FILE} saves "${name}" as ${saved}. The site's own environment is the one used.`,
    `  To save what the site says: nextly sites remove ${name} && nextly sites add ${name} ${url} --env ${reported}`,
  ];
}

/**
 * The parts of a started run's job this command line reads, bounded as every other answer from a
 * site is, and nothing more: a site's other job fields are dropped unread. Its ID is a UUID, as the
 * site's run record makes every run ID, so nothing in it reaches a terminal as anything but text;
 * the state is one of the run states, and progress is counts.
 */
const SiteJobSchema = z.object({
  id: z.string().uuid(),
  state: z.enum(DATA_RUN_STATES),
  progress: z
    .object({
      stage: z.string().max(200).optional(),
      done: z.number().int().min(0).optional(),
      total: z.number().int().min(0).optional(),
    })
    .optional(),
});

/**
 * A plan as a site's door answers with one, bounded as every other answer from a site is: the
 * parts this command line shows, and nothing more. Read for one operation's run and for each
 * operation of a plan.
 *
 * @experimental
 */
export const SitePlanSchema = z.object({
  id: z.string().max(100),
  fingerprint: z.string().max(200),
  level: z.enum(RISK_LEVELS),
  steps: z.array(z.string().max(2000)).max(500),
  triggers: z
    .array(
      z.object({
        kind: z.enum(["webhook", "email", "search"]),
        count: z.number().int().min(0).optional(),
        detail: z.string().max(500).optional(),
      })
    )
    .max(500),
});

/**
 * The approval request a held run waits in, as a site's door answers it: for one operation's run
 * and for a plan held as one request.
 *
 * @experimental
 */
export const SiteApprovalRefSchema = z.object({
  id: z.string().max(100),
  link: z.string().max(2048),
  expiresAt: z.string().max(64),
  state: z.literal("waiting"),
  // What it asks in one line; a site before it sent one sends none. A long one is cut to show,
  // never a reason to lose the request it names.
  summary: z
    .string()
    .max(20_000)
    .transform(text => text.slice(0, 500))
    .optional(),
});

/**
 * A run's answer from the door, for a run that went ahead, was planned, is held, or started a
 * long operation's background run, whose job it hands back.
 */
const RunAnswerSchema = z
  .object({
    status: z.enum(["done", "planned", "held", "started"]),
    exitCode: z.number().int().min(0).max(255),
    result: z.unknown().optional(),
    plan: SitePlanSchema.optional(),
    approval: SiteApprovalRefSchema.optional(),
    job: SiteJobSchema.optional(),
    // A list's page: the cursor goes back to the site as `--after`, so it is bounded like any
    // other text a site sends.
    page: z
      .object({
        limit: z.number().int().min(0).max(100_000),
        next: z.string().max(500).nullable(),
        total: z.number().int().min(0).nullable(),
        truncated: z.boolean(),
      })
      .optional(),
  })
  // A started run is followed by its ID, so its answer always carries its job.
  .refine(answer => answer.status !== "started" || answer.job !== undefined);

/**
 * How a run on a site ended, as the door answered: its exit code, its
 * result, and its plan and approval request where it has them.
 *
 * @experimental
 */
export type SiteRunAnswer = z.output<typeof RunAnswerSchema>;

/**
 * The exit code a refusal ending a run on a site ends with: 2 where
 * something named must be fixed or allowed first (a site not saved, not
 * signed in, AI access off, an operation not offered, no shared protocol
 * version, or the site's own refusal, its approval policy's and one of the
 * operation's own included), 1
 * where the run could not run.
 *
 * @experimental
 */
export function siteRefusalExitCode(error: unknown): 1 | 2 {
  if (!(error instanceof CliError)) return 1;
  if (error.logContext?.runRefused === true) return 2;
  return [
    "SITE_NOT_SAVED",
    "SITE_NOT_SIGNED_IN",
    "SITE_SIGN_IN_ELSEWHERE",
    "AI_ACCESS_OFF",
    "SITE_OPERATION_NOT_OFFERED",
    "PROTOCOL_VERSION_UNSUPPORTED",
    "AI_ACCESS_LEVEL_EXCEEDED",
    // Refused before anything was changed: the message says how long to wait.
    "AGENT_CHANGE_LIMIT_REACHED",
    "AGENT_CHANGES_NOT_COUNTED",
    "ACTING_PERSON_NOT_PERMITTED",
    "APPROVALS_NOT_AVAILABLE",
    // The approval policy's own refusals, each before anything changed, read from its one list.
    ...POLICY_REFUSAL_CODES,
  ].includes(error.code)
    ? 2
    : 1;
}

/**
 * Sends the run of `operation` with `input` to `site`'s door, as its
 * credential, and answers how it ended.
 *
 * @throws CliError naming why the door refused it, or why it failed.
 * @experimental
 */
export async function runOnSite(
  site: ReachedSite,
  run: { operation: string; input: unknown; dryRun: boolean },
  fetcher: SiteFetch
): Promise<SiteRunAnswer> {
  const answer = await callSite(fetcher, site.saved.url, "/command", {
    method: "POST",
    bearer: site.token,
    headers: doorHeaders(),
    body: {
      operation: run.operation,
      ...(run.input === undefined ? {} : { input: run.input }),
      ...(run.dryRun ? { dryRun: true } : {}),
    },
  });
  if (answer === null) {
    throw siteCallFailed(site.saved.url, null, { code: null, message: null });
  }
  if (answer.status !== 200 && answer.status !== 202) {
    throw doorRefusal(site.saved, answer);
  }
  const parsed = RunAnswerSchema.safeParse(answer.body);
  if (!parsed.success) {
    throw siteCallFailed(site.saved.url, answer.status, {
      code: null,
      message: "Its answer is not one this command line can read.",
    });
  }
  return parsed.data;
}
