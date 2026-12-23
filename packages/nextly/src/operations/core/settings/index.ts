/**
 * `nextly settings get [key]` and `nextly settings set <key> <value>`: the
 * site's settings, read and changed as the person, as the settings screen
 * reads and changes them.
 *
 * Reading needs `read-settings` and changing needs `update-settings`, asked of
 * the person by the run path before anything is read, and again by the
 * settings namespace on each call. A change is the settings screen's change,
 * parsed by the same schema and recorded in the activity log under the person.
 *
 * Changing an ordinary setting is a `change`. A setting that guards sign-in
 * or the site's security raises the run to `critical`, so on a live site it
 * waits for a person's approval on the approval page:
 * - `siteUrl`: every sign-in, password-reset and invitation link is built on
 *   it, so changing it can send those links to another site;
 * - `adminEmail`: the site's own notices go to it.
 * The rules for signing in themselves (registration, password length) are in
 * the site's code, not its settings, and change only with a deploy.
 *
 * @module operations/core/settings
 * @experimental
 */
import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import {
  SETTABLE_SETTINGS,
  type SettingsUpdate,
} from "../../../services/general-settings/settings-update";
import {
  defineOperation,
  type OperationContext,
  type OperationDefinition,
  type OperationEffects,
} from "../../definition";
import { siteNextly } from "../site-nextly";

/**
 * The settings that guard sign-in and the site's security: a change to one is
 * `critical`.
 *
 * @experimental
 */
export const SECURITY_SETTINGS: ReadonlySet<keyof SettingsUpdate> = new Set([
  "siteUrl",
  "adminEmail",
]);

/** Each setting a person may set, as the commands name it. */
const SETTING_KEY = z.enum(
  SETTABLE_SETTINGS as [keyof SettingsUpdate, ...Array<keyof SettingsUpdate>]
);

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

const GET_INPUT = z
  .object({
    /**
     * The settings to read, as the words after the command: one, several, or
     * none for every setting a person may set. A list, so the command line
     * may leave it out (`nextly settings get`).
     */
    key: z.array(SETTING_KEY).optional(),
  })
  .strict();

/** The settings read, each as stored: null where it was never set. */
const SETTINGS = z.record(z.string(), z.string().nullable());

const GET_OUTPUT = z.object({ settings: SETTINGS });

const SET_INPUT = z
  .object({
    key: SETTING_KEY,
    /** The new value; an empty value clears the setting. */
    value: z.string(),
  })
  .strict();

const SET_OUTPUT = z.object({
  key: z.string(),
  /** The setting as stored after the change: null where it was cleared. */
  value: z.string().nullable(),
});

/** A value as a person writes it, stored: an empty value clears the setting. */
function storedValue(value: string): string | null {
  return value === "" ? null : value;
}

/** A setting's value in words: quoted, or "not set". */
function shownValue(value: string | null | undefined): string {
  return value === null || value === undefined ? "not set" : `"${value}"`;
}

/**
 * The setting's value now, read as the person, so the plan can say what it
 * replaces; not read where the person may change the settings but not read
 * them, since a change needs only `update-settings`.
 */
async function valueNow(
  context: OperationContext,
  key: keyof SettingsUpdate
): Promise<{ read: true; value: string | null } | { read: false }> {
  try {
    const all = await siteNextly(context, "settings.set").settings.get();
    return { read: true, value: all[key] };
  } catch (error) {
    if (error instanceof NextlyError && error.code === "FORBIDDEN") {
      return { read: false };
    }
    throw error;
  }
}

const settingsGetOperation = defineOperation({
  id: "settings.get",
  version: 1,
  command: ["settings", "get"],
  positional: ["key"],
  aliases: [],
  summary: "Show the site's settings, or one of them",
  description: `Reads the site's settings as the settings screen shows them: ${SETTABLE_SETTINGS.join(", ")}. Name one or more to read just those. A setting never set reads as null. Reads only; needs read-settings.`,
  input: GET_INPUT,
  output: GET_OUTPUT,
  level: "read",
  effects: READS,
  doors: ["local", "site"],
  permission: { kind: "permission", name: "read-settings" },
  dryRun: false,
  long: false,
  examples: [
    { summary: "Every setting", input: {} },
    { summary: "The site's name", input: { key: ["applicationName"] } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const all = await siteNextly(context, "settings.get").settings.get();
    const named = input.key ?? [];
    return {
      settings:
        named.length === 0
          ? { ...all }
          : Object.fromEntries(named.map(key => [key, all[key]])),
    };
  },
  text: result =>
    Object.entries(result.settings).map(
      ([key, value]) => `${key}: ${value ?? "(not set)"}`
    ),
});

const settingsSetOperation = defineOperation({
  id: "settings.set",
  version: 1,
  command: ["settings", "set"],
  positional: ["key", "value"],
  aliases: [],
  summary: "Change one of the site's settings",
  description: `Changes one of the site's settings, as the settings screen changes it: ${SETTABLE_SETTINGS.join(", ")}. An empty value clears it. The value is checked as the screen checks it (a URL for siteUrl and logoUrl, an email address for adminEmail). Changing ${[...SECURITY_SETTINGS].join(" or ")}, which guard sign-in links and the site's notices, is critical: on a live site it waits for a person's approval on the approval page. Needs update-settings; with read-settings too, the plan shows the value it replaces.`,
  input: SET_INPUT,
  output: SET_OUTPUT,
  level: "change",
  raise: [
    {
      when: `the setting guards sign-in or the site's security (${[...SECURITY_SETTINGS].join(", ")})`,
      level: "critical",
      applies: ({ input }) => SECURITY_SETTINGS.has(input.key),
    },
  ],
  effects: {
    // The value it replaces is gone, as the screen's own save replaces it.
    destroys: true,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local", "site"],
  permission: { kind: "permission", name: "update-settings" },
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Rename the site",
      input: { key: "applicationName", value: "Corner Bakery" },
    },
    {
      summary: "Move the site to a new address (critical)",
      input: { key: "siteUrl", value: "https://corner.example" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const now = await valueNow(context, input.key);
    const next = storedValue(input.value);
    return {
      steps: [
        now.read
          ? `Change ${input.key} from ${shownValue(now.value)} to ${shownValue(next)}.`
          : `Change ${input.key} to ${shownValue(next)}.`,
      ],
      triggers: [],
      // The value it replaces, where the person may read it: a run approved
      // after someone else changed it is out of date rather than replacing a
      // value no one was shown.
      target: {
        key: input.key,
        from: now.read ? now.value : { notRead: true },
        to: next,
      },
      summary: {
        action: "Change",
        count: 1,
        unit: { one: "setting", other: "settings" },
        detail: input.key,
      },
    };
  },
  run: async (context, input) => {
    const { item } = await siteNextly(context, "settings.set").settings.update({
      data: { [input.key]: storedValue(input.value) },
    });
    return { key: input.key, value: item[input.key] };
  },
  text: result => [`${result.key} is now ${shownValue(result.value)}.`],
});

/** The operations on the site's settings. */
export const SETTINGS_OPERATIONS: readonly OperationDefinition[] = [
  settingsGetOperation,
  settingsSetOperation,
];
