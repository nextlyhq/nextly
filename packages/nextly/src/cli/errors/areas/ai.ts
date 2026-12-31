/**
 * Codes for an AI task's run that ended without a result: the task came
 * without its description, named no entry to read or no one to read as, its
 * caller no longer stood or couldn't be asked about, a monthly budget had no
 * room for it or its model had no price to estimate it with, the provider
 * refused it, took too long, couldn't be reached or failed, the model's
 * answer wasn't in the task's shape, or the task keeps its result somewhere
 * the site can't write yet. And the codes of a key test's failed checks
 * (`nextly ai test`, and Test my key in the AI settings): a key refused,
 * missing or no longer readable, a model unknown or out of reach, a rate
 * limit, an account with no credit, a model with no structured output, a
 * vision model that didn't see the image; and
 * why the test couldn't run at all.
 *
 * The AI package's run pipeline throws each as a `NextlyError` under the
 * same code, so a run started from the admin, an agent or the command line
 * names the same code and docs page. Its message names the provider and the
 * model role at most: never what was sent, what came back, or a key. The one
 * exception is an answer of the wrong shape, which core's AI service refuses
 * itself, after the pipeline hands the answer back; its error is read here
 * by its reason.
 *
 * @module cli/errors/areas/ai
 * @experimental
 */

import type { NextlyError } from "../../../errors/nextly-error";
import { CliError, type CliErrorParts } from "../cli-error";
import { defineCodes } from "../define";

/**
 * The error under `code` (and `reason`, where the code is shared), as the
 * terminal reads it: its own message, then why and what next.
 */
function from(code: string, why: string, next: string, reason?: string) {
  return [
    {
      code,
      ...(reason === undefined ? {} : { reason }),
      describe: (error: NextlyError): CliErrorParts => ({
        what: error.publicMessage,
        why,
        next,
      }),
    },
  ];
}

export const AI_CODES = defineCodes({
  AI_KEY_REFUSED: {
    cause:
      "A key test found an AI provider refusing its key: the key is revoked, mistyped, or not one the provider accepts.",
    from: from(
      "AI_KEY_REFUSED",
      "The provider answered the key test's request by refusing its key (a 401, or its own code for a bad key). Every request with that key would be refused the same way, so no AI task can use the provider until the key is fixed.",
      "Set a working key in the variable the message names, where the site runs, or enter it again in Settings › AI, then test again with `nextly ai test`."
    ),
  },
  AI_KEY_MISSING: {
    cause:
      "A key test found no key for an AI provider that needs one: its variable isn't set where the site runs, and no key is saved in the AI settings.",
    from: from(
      "AI_KEY_MISSING",
      "Each provider's key is read from its environment variable first, then from a key saved in the AI settings. Neither holds one, so nothing could be sent to the provider.",
      "Set the variable the message names where the site runs, or save a key in Settings › AI, then test again with `nextly ai test`."
    ),
  },
  AI_KEY_UNREADABLE: {
    cause:
      "A key test found a key saved in the AI settings that can no longer be opened, because the site's secret changed since it was saved.",
    from: from(
      "AI_KEY_UNREADABLE",
      "A saved key is sealed under the site's secret, `NEXTLY_SECRET`. Sealed under another secret, it can't be opened, so nothing could be sent to the provider. The key itself is unharmed at the provider.",
      "Enter the key again in Settings › AI, or put the previous secret in `NEXTLY_SECRET_PREVIOUS` so the key opens and is sealed again, then test again with `nextly ai test`."
    ),
  },
  AI_MODEL_UNKNOWN: {
    cause:
      "A key test found an AI provider that doesn't know the model a role names: the name is mistyped, or the model was retired.",
    from: from(
      "AI_MODEL_UNKNOWN",
      "The provider took the key and answered that it has no model of that name (a 404, or its own code for an unknown model). Every task on the role would fail the same way.",
      "Check the model's name for the role in Settings › AI or in `ai({ roles })`, then test again with `nextly ai test`."
    ),
  },
  AI_MODEL_NO_ACCESS: {
    cause:
      "A key test found that an AI provider's key may not use the model a role names, though the provider accepts the key.",
    from: from(
      "AI_MODEL_NO_ACCESS",
      "The provider took the key and answered that it has no access to that model (a 403, or its own code for a permission refused). Some models need an account tier, a region or a request for access first.",
      "Give the key access to the model in the provider's account, or choose another model for the role in Settings › AI, then test again with `nextly ai test`."
    ),
  },
  AI_RATE_LIMITED: {
    cause:
      "A key test found an AI provider limiting the requests its key may make, so the check wasn't answered.",
    from: from(
      "AI_RATE_LIMITED",
      "The provider answered that the key has made too many requests for now (a 429, or its own code for a rate limit). The limit frees itself after a while; the key and the model may be fine.",
      "Wait a minute and test again with `nextly ai test`, or check the account's limits with the provider."
    ),
  },
  AI_PROVIDER_QUOTA_USED_UP: {
    cause:
      "A key test found an AI provider saying the account behind its key has no credit left, so the check wasn't answered.",
    from: from(
      "AI_PROVIDER_QUOTA_USED_UP",
      "The provider answered that the account has used its credit or quota (OpenAI's `insufficient_quota`, for example). Unlike a rate limit, waiting doesn't free it: the account needs paying for or its limit raising.",
      "Check the account's billing with the provider, then test again with `nextly ai test`."
    ),
  },
  AI_STRUCTURED_OUTPUT_UNSUPPORTED: {
    cause:
      "A key test found that the model a role names didn't answer in the shape asked: it doesn't do structured output, which the fast and writer roles need.",
    from: from(
      "AI_STRUCTURED_OUTPUT_UNSUPPORTED",
      "The fast and writer roles' tasks answer in a fixed shape, and the key test asked the model for a tiny one. The model answered with something else, or the provider refused to ask for a shape, so a task on the role would fail the same way.",
      "Choose a model for the role that supports structured output in Settings › AI or in `ai({ roles })`, then test again with `nextly ai test`."
    ),
  },
  AI_VISION_UNSUPPORTED: {
    cause:
      "A key test found that the model the vision role names didn't name the colour of a tiny image it was sent: it doesn't take images in, or ignored the image.",
    from: from(
      "AI_VISION_UNSUPPORTED",
      "The vision role's tasks show a model an image and read what it says of it, so the key test sends the model a tiny one-colour image and asks its colour. An answer that doesn't name the colour, a refusal or another colour, is one from a model that didn't see the image, so a task on the role would describe an image it never saw.",
      "Choose a model for the vision role that takes images in, in Settings › AI or in `ai({ roles })`, then test again with `nextly ai test`."
    ),
  },
  AI_NOT_CONFIGURED: {
    cause:
      "`nextly ai test` ran on a site with no AI: no package provides it, or AI is turned off for the site.",
    from: [
      ...from(
        "SERVICE_UNAVAILABLE",
        "AI is added to a site by a package that provides it, `@nextlyhq/plugin-ai`, listed in the plugins of its Nextly config. This site lists none, so there is nothing to test.",
        "Add it with `nextly plugins add @nextlyhq/plugin-ai`, then run `nextly ai test` again.",
        "ai-no-ai-package"
      ),
      ...from(
        "SERVICE_UNAVAILABLE",
        'AI is turned off by `NEXTLY_AI=off` where the site runs, or by `ai: "off"` in its Nextly config, so nothing is sent to a provider, a key test included.',
        'Remove `NEXTLY_AI=off` or `ai: "off"` to turn AI on, then run `nextly ai test` again.',
        "ai-turned-off"
      ),
    ],
  },
  AI_KEY_TEST_UNAVAILABLE: {
    cause:
      "`nextly ai test` ran with an AI package older than the key test, which can't test keys.",
    from: from(
      "SERVICE_UNAVAILABLE",
      "Nextly asks the package that provides AI to test its keys, and a package from before the key test has no way to.",
      "Upgrade `@nextlyhq/plugin-ai` and Nextly together to the same version, then run `nextly ai test` again.",
      "ai-key-test-unavailable"
    ),
  },
  AI_TASK_NOT_DESCRIBED: {
    cause:
      "The AI package was handed a run without its task's description (instructions, shapes and fields), which a Nextly older than the package doesn't give, so nothing was sent to a model.",
    from: from(
      "AI_TASK_NOT_DESCRIBED",
      "Nextly describes each AI task to the AI package with every run, and the package builds the model's request from that description. A Nextly older than the package sends none, and a request can't be built without it.",
      "Upgrade Nextly and @nextlyhq/plugin-ai together to the same version, then run the task again."
    ),
  },
  AI_TARGET_NOT_AN_ENTRY: {
    cause:
      "An AI task that reads the fields of one entry was run on a whole collection, or with no target at all, naming no entry or Single, so there was nothing to read and nothing was sent to a model.",
    from: from(
      "AI_TARGET_NOT_AN_ENTRY",
      "The task declares the fields it reads, and the AI package reads them from the one entry, or the Single, a run names. A run that names a collection without an entry, or names nothing, gives it none to read.",
      "Run the task on one entry: name the entry's id with its collection, or name a Single."
    ),
  },
  AI_TARGET_NOT_FOUND: {
    cause:
      "The entry or Single an AI task's run names isn't one the site has, or one the run's caller may read, so nothing was read or sent to a model.",
    from: from(
      "AI_TARGET_NOT_FOUND",
      "The AI package reads what a run names only as its caller, and only from a collection or Single the site's registry knows. The entry is gone, the caller may not read it (which Nextly answers the same way, as REST does), or the registry didn't know the name or couldn't be read, so the run doesn't go on as if nothing were held back.",
      "Check the collection or Single and the entry's id, and that the person or API key the run is for may read it, then run the task again."
    ),
  },
  AI_RUN_HAS_NO_READER: {
    cause:
      "An AI task that reads content was run as trusted server code, which names no one to read the content as, so nothing was read or sent to a model.",
    from: from(
      "AI_RUN_HAS_NO_READER",
      "A run reads content as its caller, judged as that person's or API key's own read would be. Trusted server code names no caller, so a task that reads content has no one to read it as.",
      "Run the task as a person, or with an API key, that may read what it reads."
    ),
  },
  AI_CALLER_NOT_RECHECKABLE: {
    cause:
      "The AI package was handed a run with no way to ask again, during the run, whether its caller may still use it, which a Nextly older than the package doesn't give, so nothing was read or sent to a model.",
    from: from(
      "AI_CALLER_NOT_RECHECKABLE",
      "Before each model call the AI package asks Nextly again whether whoever the run is for still stands: their API key not revoked, expired or changed, their account active. A Nextly older than the package can't be asked, and a run doesn't go on with a caller nobody can re-check.",
      "Upgrade Nextly and @nextlyhq/plugin-ai together to the same version, then run the task again."
    ),
  },
  AI_CALLER_NO_LONGER_STANDS: {
    cause:
      "Whoever an AI task's run was for could no longer use it when it was about to call a model (their API key revoked, expired or changed, or their account no longer active), so the run stopped and nothing more was sent.",
    from: from(
      "AI_CALLER_NO_LONGER_STANDS",
      "Before each model call, the first try, each retry and a fallback, the AI package asks Nextly again whether whoever the run is for still stands. They didn't, so the run stopped there, whatever it had done before.",
      "Run the task again as a person, or with an API key, that may still use AI. If the key was revoked on purpose, nothing needs doing."
    ),
  },
  AI_RESULT_TARGET_UNAVAILABLE: {
    cause:
      "An AI task keeps its result as a suggestion or a draft, which this version of the AI package can't write yet, so nothing was sent to a model and nothing was written.",
    from: from(
      "AI_RESULT_TARGET_UNAVAILABLE",
      "A task's result is kept only where core gives the run a place for it, judged before a model is asked: one field of one entry, as the person the run is for, and never published. The site's Nextly gives this run none, as one older than its AI package does.",
      "Upgrade @nextlyhq/plugin-ai and Nextly together, then run the task again."
    ),
  },
  AI_IMAGE_INPUT_UNAVAILABLE: {
    cause:
      "An AI task needs a model to see an image, which this version of the AI package can't send yet, so nothing was sent to a model and nothing was written.",
    from: from(
      "AI_IMAGE_INPUT_UNAVAILABLE",
      "Every request this version of the AI package builds is text, so a model asked about an image would answer about one it never saw. A task that declares it needs image input is refused before its content is read or sent, so the run costs nothing.",
      "Upgrade @nextlyhq/plugin-ai and Nextly together, then run the task again."
    ),
  },
  AI_BUDGET_USED_UP: {
    cause:
      "An AI task's estimated cost would have taken a monthly AI budget (the site's, the person's own or the task's) past its limit, so it was refused before anything was sent to a model.",
    from: from(
      "AI_BUDGET_USED_UP",
      "Before a run reads anything, its cost is estimated from the model's price and a default size of 2,000 tokens in and 1,000 out (tasks don't carry a size of their own yet), and again before it sends anything, from the size of what it would send; each is added to what the budget's runs have cost this month. A run that would go past the limit is refused; the budget starts again on the 1st of next month (UTC). Every amount is an estimate.",
      "Wait for the budget to start again, or raise it in Settings › AI."
    ),
  },
  AI_MODEL_NOT_PRICED: {
    cause:
      "A monthly AI budget applies to an AI task, and a model its role may call has no price, so its cost couldn't be estimated and it was refused before anything was read or sent to a model.",
    from: from(
      "AI_MODEL_NOT_PRICED",
      "A budget is checked against each run's estimated cost, which needs the model's price per million tokens. The AI package ships prices for the models of OpenAI, Anthropic, Google and Mistral it lists; a model it doesn't list, a deployment's own name, or a model run locally has none until the owner gives it one.",
      "Give the model a price in Settings › AI (a local model can be given a price of zero), then run the task again."
    ),
  },
  AI_PROVIDER_REFUSED: {
    cause:
      "The AI provider refused an AI task's request: its key (a 401 or 403 answer) or the request itself (another 4xx answer), so nothing was written.",
    from: from(
      "AI_PROVIDER_REFUSED",
      "The provider answered that it won't take the request. A refused key has been revoked, mistyped or has no access to the model; a refused request is one the same provider would refuse again, so it isn't retried.",
      "Enter a working key in Settings › AI, or check the model the role names, then run the task again."
    ),
  },
  AI_PROVIDER_TIMED_OUT: {
    cause:
      "The AI provider didn't answer an AI task's request in time: every try ran past its time limit, or the run's deadline came first, so nothing was written.",
    from: from(
      "AI_PROVIDER_TIMED_OUT",
      "Each try at the model has a time limit, and the whole run has a deadline: a try that runs past its limit is stopped and retried, at most twice, while enough of the deadline is left. The provider may be overloaded, or the model slow for this request.",
      "Run the task again later, or map the role to a faster model or give it a fallback in Settings › AI."
    ),
  },
  AI_PROVIDER_UNREACHABLE: {
    cause:
      "The AI provider couldn't be reached for an AI task's request: no connection, or an address the site won't send requests to, so nothing was written.",
    from: from(
      "AI_PROVIDER_UNREACHABLE",
      "No answer came back at all. The provider may be down, the address in the AI settings or config may be wrong, or it is an address inside your network that the site isn't allowed to reach.",
      "Check the provider's address, and that the site can reach it, then run the task again."
    ),
  },
  AI_PROVIDER_FAILED: {
    cause:
      "The AI provider answered an AI task's request with a failure of its own (busy, or failing) on every try, or with an answer that couldn't be read, so nothing was written.",
    from: from(
      "AI_PROVIDER_FAILED",
      "The provider took the request and failed it: a busy (429) or failing (5xx) answer is retried at most twice before the run gives up.",
      "Run the task again later, or give the role a fallback on another provider in Settings › AI."
    ),
  },
  AI_ANSWER_UNUSABLE: {
    cause:
      "The AI provider's answer to an AI task couldn't be read: it wasn't in the shape the task asks for, or wasn't an answer at all, so the run was stopped and nothing was written.",
    from: from(
      "EXTERNAL_SERVICE_ERROR",
      "Every answer is checked against the task's output shape before anything is done with it. An answer of another shape is never used, whatever it says, so content that tries to give the model other instructions can't make a task do anything else.",
      "Run the task again. If it keeps failing, map the task's role to a model that follows structured output well.",
      "ai-provider-answer-unreadable"
    ),
  },
  AI_SETUP_KEY_AS_ARGUMENT: {
    cause:
      "`nextly ai setup` was given a key as a command-line argument (`--key` or `--api-key`), which it never takes, so it stopped before anything was changed.",
  },
  AI_SETUP_ANSWER_NEEDED: {
    cause:
      "`nextly ai setup` ran with no terminal to ask at, or with `--non-interactive`, and an answer it needs had no flag, so it stopped before anything was changed.",
  },
  AI_SETUP_KEY_SHAPE: {
    cause:
      "`nextly ai setup` was given a key with characters an environment file can't hold safely, or of a length no key has, so nothing was written.",
  },
  AI_SETUP_ENV_FILE_UNSAFE: {
    cause:
      "`nextly ai setup` would have written a key into an environment file that git tracks or doesn't ignore, or that is a link out of the project, so nothing was written.",
  },
  AI_SETUP_ENV_VALUE_DIFFERS: {
    cause:
      "`nextly ai setup` found the provider's key variable already holding another value in the project's environment file, which it never overwrites, so nothing was written.",
  },
  AI_SETUP_PROVIDER_NEEDS_CONFIG: {
    cause:
      "`nextly ai setup` was asked for a provider it can't set up with a key alone, or one the site's config doesn't name, so it printed the config to add and changed nothing more.",
  },
  AI_SETUP_FLAG_INVALID: {
    cause:
      "`nextly ai setup` was given a `--role` or `--budget` it can't read, so it stopped before anything was changed.",
  },
  AI_SETUP_TURNED_OFF: {
    cause:
      '`nextly ai setup` ran on a site where AI is turned off, by `NEXTLY_AI=off` or `ai: "off"` in its config, so nothing was changed.',
  },
  AI_SETUP_SITE_HAS_NO_AI: {
    cause:
      "`nextly ai setup` or `nextly ai status` reached a site that offers no AI settings: it has no AI package, or one older than its settings.",
  },
});

/** The command's words, as a refusal names it. */
const SETUP = "`nextly ai setup`";

/**
 * A key given as an argument, refused naming the flag alone: the value is
 * never echoed, since it already reached the shell's history.
 */
export function aiSetupKeyAsArgument(flag: string): CliError {
  return new CliError("AI_SETUP_KEY_AS_ARGUMENT", {
    what: `${SETUP} takes no key on the command line (${flag}), so nothing was changed.`,
    why: "A command line's words are kept in the shell's history and shown in the process list, where anyone on the machine can read them.",
    next: "Set the provider's key variable (such as OPENAI_API_KEY) in the environment, pipe the key in with --key-stdin, or leave both out and type it at the hidden prompt. If the key reached your shell history, replace it with the provider.",
  });
}

/** An answer with no flag where nothing can be asked, naming what gives it. */
export function aiSetupAnswerNeeded(question: string, give: string): CliError {
  return new CliError("AI_SETUP_ANSWER_NEEDED", {
    what: `${SETUP} needs to know ${question}, and there is no terminal to ask at, so nothing was changed.`,
    why: "With no terminal, with --non-interactive, or under a coding agent, the command asks nothing and needs a flag for each answer.",
    next: `Give ${give}, then run it again.`,
  });
}

/** A key an environment file can't hold safely, naming the variable alone. */
export function aiSetupKeyShape(variable: string): CliError {
  return new CliError("AI_SETUP_KEY_SHAPE", {
    what: `The key given for ${variable} has characters an environment file can't hold safely, or a length no key has, so nothing was written.`,
    why: "A key is written as one line, `NAME=value`, which Next.js reads with variable expansion: a space, a quote, a `#`, a `$` or a line break would change what is read. Every provider's keys are letters, digits and `._~+/=:-`.",
    next: "Copy the key again from the provider's dashboard, with nothing before or after it, and run `nextly ai setup` again.",
  });
}

/** An environment file a key must not be written to, and why. */
export function aiSetupEnvFileUnsafe(file: string, reason: string): CliError {
  return new CliError("AI_SETUP_ENV_FILE_UNSAFE", {
    what: `${SETUP} won't write a key into ${file}: ${reason}. Nothing was written.`,
    why: "A key in a file git keeps is a key in the repository's history, pushed wherever it goes; a link out of the project writes somewhere the project doesn't own.",
    next: `Add ${file} to .gitignore (or create .env.local, which Next.js reads first and which is ignored by default), or set the key in your shell's environment, then run \`nextly ai setup\` again.`,
  });
}

/**
 * An env file git already tracks: ignoring it now doesn't stop git keeping
 * it, so the way out is different.
 */
export function aiSetupEnvFileTracked(file: string): CliError {
  return new CliError("AI_SETUP_ENV_FILE_UNSAFE", {
    what: `${SETUP} won't write a key into ${file}: git tracks it. Nothing was written.`,
    why: "A key in a file git keeps is a key in the repository's history, pushed wherever it goes. Adding a tracked file to .gitignore doesn't stop git keeping it.",
    next: `Stop git tracking it (\`git rm --cached ${file}\`, which keeps the file on disk) and add it to .gitignore, or set the key in your shell's environment, then run \`nextly ai setup\` again.`,
  });
}

/**
 * An env file setup can't edit with certainty: nothing is written, and the
 * line to add by hand is given, with the file, never the key.
 */
export function aiSetupEnvLineByHand(
  file: string,
  variable: string,
  reason: string
): CliError {
  return new CliError("AI_SETUP_ENV_FILE_UNSAFE", {
    what: `${SETUP} won't write a key into ${file}: ${reason}. Nothing was written.`,
    why: "Setup writes an env file only where the edit is certain; anything else is left for a person to do, so no line is changed by mistake.",
    next: `Add the line ${variable}=<your key> to ${file} yourself (or set ${variable} in your shell's environment), then run \`nextly ai setup\` again.`,
  });
}

/** A key variable that already holds another value, naming the file and the variable alone. */
export function aiSetupEnvValueDiffers(
  file: string,
  variable: string
): CliError {
  return new CliError("AI_SETUP_ENV_VALUE_DIFFERS", {
    what: `${variable} already holds a different value in ${file}, and ${SETUP} never overwrites one. Nothing was written.`,
    why: "The line may be a key in use, or one kept on purpose; replacing it could break whatever reads it.",
    next: `Edit ${variable} in ${file} yourself, or remove the line and run \`nextly ai setup\` again.`,
  });
}

/** A provider setup can't do with a key alone, with the config lines to add. */
export function aiSetupProviderNeedsConfig(
  what: string,
  lines: readonly string[]
): CliError {
  return new CliError("AI_SETUP_PROVIDER_NEEDS_CONFIG", {
    what: `${what} Nothing more was changed.`,
    why: "A provider, and the address it is reached at, are named in the site's config: setup fills in keys, role models and a budget, never the config's providers.",
    next: `Add this to nextly.config.ts, then run \`nextly ai setup\` again:\n${lines.join("\n")}`,
  });
}

/** A `--role` or `--budget` setup can't read, naming the flag and what it takes. */
export function aiSetupFlagInvalid(flag: string, takes: string): CliError {
  return new CliError("AI_SETUP_FLAG_INVALID", {
    what: `${SETUP} can't read the ${flag} it was given, so nothing was changed.`,
    why: `${flag} takes ${takes}.`,
    next: `Give ${flag} as it takes, or leave it out to be asked, then run \`nextly ai setup\` again.`,
  });
}

/** AI turned off for the site: setup changes nothing. */
export function aiSetupTurnedOff(): CliError {
  return new CliError("AI_SETUP_TURNED_OFF", {
    what: "AI is turned off for this site, so `nextly ai setup` changed nothing.",
    why: 'AI is turned off by `NEXTLY_AI=off` in the environment or `ai: "off"` in the Nextly config, which wins over everything setup could change.',
    next: 'Remove `NEXTLY_AI=off` or `ai: "off"` to turn AI on, then run `nextly ai setup` again.',
  });
}

/**
 * An AI plugin added, or already added, that this project still doesn't
 * find providing AI: setup stops rather than add it again.
 */
export function aiSetupPluginNotFound(pkg: string): CliError {
  return new CliError("AI_SETUP_SITE_HAS_NO_AI", {
    what: `${pkg.charAt(0).toUpperCase()}${pkg.slice(1)} is added, but this project finds no plugin providing AI, so \`nextly ai setup\` stopped rather than add it again. Nothing more was changed.`,
    why: 'Setup finds the AI plugin by the capability its manifest declares (provides: ["ai"]) and by the site\'s own list of what its plugins provide. A plugin older than that declaration, or one turned off in the config (enabled: false), provides nothing setup can find.',
    next: "Upgrade the AI plugin and Nextly together, or turn the plugin on in nextly.config.ts, then run `nextly ai setup` again.",
  });
}

/** A live site that offers no AI settings. */
export function aiSetupSiteHasNoAI(site: string, command: string): CliError {
  return new CliError("AI_SETUP_SITE_HAS_NO_AI", {
    what: `${site} offers no AI settings to \`${command}\`: it has no AI package, or one older than its settings' operations. Nothing was changed.`,
    why: "On a live site, AI's settings are changed through its command door, which offers only the operations its own packages bring.",
    next: "Adding an AI plugin is done in code: run `nextly ai setup` on your machine, deploy, and set the provider's key in your host's environment settings. Then run this again.",
  });
}
