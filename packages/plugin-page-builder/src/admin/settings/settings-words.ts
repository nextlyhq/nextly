/**
 * What the Page Builder's Settings screen says, in one place, so the admin
 * page and the builder's dialog say the same thing.
 *
 * Imports nothing, so a test or a server module can read the words without
 * loading the screen.
 *
 * @module admin/settings/settings-words
 */

/** The screen's name: its heading, the menu item and the dialog's title. */
export const SETTINGS_TITLE = "Settings";

/**
 * What the screen holds, said under its heading, and when a change on the tab
 * shown reaches the live site: once saved, but a font's only once the design
 * changes are published.
 *
 * @param tab - The tab shown
 * @returns The sentences under the heading
 */
export function settingsIntro(tab: SettingsTab): string {
  return `Settings for the whole site. ${
    tab === "fonts"
      ? "Font changes wait until you publish design changes."
      : "Changes apply to the live site when you save them."
  }`;
}

/** What someone who may not change the site's settings is told. */
export const SETTINGS_NOT_YOURS =
  "Only people who manage the site can change its settings.";

/** The tabs, in their order. */
export const SETTINGS_TABS = {
  general: "General",
  fonts: "Fonts",
  screenSizes: "Screen sizes",
  code: "Code",
} as const;

/** A tab's id, as the Tabs control and a request to open one name it. */
export type SettingsTab = keyof typeof SETTINGS_TABS;

/** The General tab's header and footer pickers. */
export const SITE_PART_WORDS = {
  header: {
    label: "Site header",
    help: "Shown on every page that doesn't choose its own header.",
    placeholder: "Choose a header",
  },
  footer: {
    label: "Site footer",
    help: "Shown on every page that doesn't choose its own footer.",
    placeholder: "Choose a footer",
  },
} as const;

/** The choice of no header (or footer) at all. */
export const SITE_PART_NONE = "None";

/** The General tab's switch for colours on words that are not the site's. */
export const WORD_COLOURS_WORDS = {
  label: "Custom colors for words",
  help: "Let selected words take any color, not only your site's colors. A custom color doesn't change when your site's colors do.",
} as const;

/** General's one way to save, and to put the saved values back. */
export const GENERAL_SAVE = "Save";
export const GENERAL_DISCARD = "Discard changes";

/** What a save of General is answered with. */
export const GENERAL_SAVED = "Settings saved.";

/** Where General's header and footer could not be read. */
export const SITE_PARTS_FAILED = "Couldn't load the site header and footer.";

/**
 * The heading of the builder's own preferences, under the site's tabs:
 * they are the person's, in this browser, and apply at once.
 */
export const EDITOR_PREFERENCES_TITLE = "Only for you";

/** The Code tab's closed part, holding what only a developer changes. */
export const FOR_DEVELOPERS = "For developers";
