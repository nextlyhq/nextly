"use client";

/**
 * The account page's Language section: the person's own interface language,
 * to follow the browser or one of the languages the admin has a catalog for,
 * each named in itself. Saved through their own profile at once, as the
 * choice is made, the one place it is set.
 *
 * @module pages/dashboard/account/AccountLanguageSection
 */
import {
  FieldShell,
  FormSection,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import type { ReactElement } from "react";

import {
  useInterfaceLanguageSave,
  useStoredInterfaceLanguage,
} from "@admin/hooks/useInterfaceLanguage";
import { useInterfaceLanguages, useT } from "@admin/lib/i18n/I18nProvider";
import { languageName } from "@admin/lib/i18n/language-name";

import { FOLLOW_BROWSER, interfaceLanguageChoices } from "./account-language";

export function AccountLanguageSection(): ReactElement | null {
  const t = useT();
  const languages = useInterfaceLanguages();
  const stored = useStoredInterfaceLanguage(true);
  const save = useInterfaceLanguageSave();
  const { shown, unavailable } = interfaceLanguageChoices(languages, stored);
  if (!shown) return null;

  // While a save is under way the choice just made shows as chosen, rather
  // than the one stored before it; a save that fails falls back to what is
  // stored, and says so.
  const chosen = save.isPending ? save.variables : stored;

  // A list that opens, rather than a row of radios: a radio group selects the
  // item an arrow key moves to, so walking down the languages would save, and
  // switch the admin into, each one passed on the way.
  return (
    <FormSection label={t("nextly.account.language")}>
      <FieldShell
        label={t("nextly.userMenu.interfaceLanguage")}
        description={t("nextly.account.languageHint")}
      >
        {({ id, describedBy }) => (
          <Select
            value={chosen ?? FOLLOW_BROWSER}
            onValueChange={value =>
              save.mutate(value === FOLLOW_BROWSER ? null : value)
            }
          >
            <SelectTrigger id={id} aria-describedby={describedBy}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FOLLOW_BROWSER}>
                {t("nextly.userMenu.followBrowser")}
              </SelectItem>
              {unavailable !== null && (
                // No `lang` on it: the words around the language's name
                // are the admin's own.
                <SelectItem
                  value={unavailable}
                  className="text-muted-foreground"
                >
                  {t("nextly.userMenu.unavailable", {
                    language: languageName(unavailable),
                  })}
                </SelectItem>
              )}
              {languages.map(language => (
                // Each language named in itself, and read out in itself.
                <SelectItem key={language} value={language} lang={language}>
                  {languageName(language)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FieldShell>
    </FormSection>
  );
}
