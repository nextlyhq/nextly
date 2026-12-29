/**
 * The translation settings under the languages: each one that exists, with
 * what it is set to and a link to where it is changed, in one card.
 *
 * Nothing is drawn, and no space taken, while none exists: an admin never meets
 * a heading, an empty card or a link that leads nowhere. A setting makes itself
 * known by being in the list the page is given; today that list is empty
 * (`TRANSLATION_SETTINGS`), and each setting is added to it when it is built.
 */

import type React from "react";

import { buttonVariants } from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";

/** One translation setting, as the card draws it. */
export interface TranslationSettingLink {
  /** Stable, for the list's keys. */
  id: string;
  /** Its name: "AI translation", "Glossary". */
  title: string;
  /** What it does, or what it is set to, in one line. */
  description: string;
  /** Its state beside the link, where it has one worth a glance ("Key set"). */
  state?: string;
  /** Where it is changed, and the link's words ("Change", "Edit glossary"). */
  action: { label: string; href: string };
}

/** The translation settings that exist. None does yet. */
const TRANSLATION_SETTINGS: readonly TranslationSettingLink[] = [];

export function TranslationSettings({
  settings = TRANSLATION_SETTINGS,
}: {
  /** The settings that exist; `TRANSLATION_SETTINGS` when not given. */
  settings?: readonly TranslationSettingLink[];
}): React.JSX.Element | null {
  if (settings.length === 0) return null;
  return (
    <section aria-labelledby="translation-settings-heading">
      {/* Named for assistive technology; the board draws the card with no heading. */}
      <h2 id="translation-settings-heading" className="sr-only">
        Translation settings
      </h2>
      <ul
        aria-labelledby="translation-settings-heading"
        className="divide-y divide-border rounded-lg border border-border bg-card"
      >
        {settings.map(setting => (
          <li
            key={setting.id}
            className="flex flex-wrap items-center gap-3 px-4 py-3"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium">{setting.title}</p>
              <p className="text-sm text-muted-foreground">
                {setting.description}
              </p>
            </div>
            {setting.state !== undefined && (
              <span className="text-sm text-muted-foreground">
                {setting.state}
              </span>
            )}
            <Link
              href={setting.action.href}
              aria-label={`${setting.action.label}: ${setting.title}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {setting.action.label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
