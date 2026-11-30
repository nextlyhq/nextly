"use client";

/**
 * The account page's Language section: the person's own interface language,
 * to follow the browser or one of the languages the admin has a catalog for,
 * each named in itself. Saved through their own profile at once, as the
 * choice is made, the one place it is set.
 *
 * @module pages/dashboard/account/AccountLanguageSection
 */
import { FormSection, Label, RadioGroup, RadioGroupItem } from "@nextlyhq/ui";
import { useId, type ReactElement } from "react";

import {
  useInterfaceLanguageSave,
  useStoredInterfaceLanguage,
} from "@admin/hooks/useInterfaceLanguage";
import { useInterfaceLanguages, useT } from "@admin/lib/i18n/I18nProvider";
import { languageName } from "@admin/lib/i18n/language-name";

import { FOLLOW_BROWSER, interfaceLanguageChoices } from "./account-language";

export function AccountLanguageSection(): ReactElement | null {
  const t = useT();
  const idPrefix = useId();
  const languages = useInterfaceLanguages();
  const stored = useStoredInterfaceLanguage(true);
  const save = useInterfaceLanguageSave();
  const { shown, unavailable } = interfaceLanguageChoices(languages, stored);
  if (!shown) return null;

  // While a save is under way the choice just made shows as chosen, rather
  // than the one stored before it; a save that fails falls back to what is
  // stored, and says so.
  const chosen = save.isPending ? save.variables : stored;
  const options = [
    ...(unavailable === null
      ? []
      : [
          {
            value: unavailable,
            label: t("nextly.userMenu.unavailable", {
              language: languageName(unavailable),
            }),
          },
        ]),
    ...languages.map(language => ({
      value: language,
      label: languageName(language),
    })),
  ];

  return (
    <FormSection
      label={t("nextly.account.language")}
      description={t("nextly.account.languageHint")}
    >
      <RadioGroup
        aria-label={t("nextly.userMenu.interfaceLanguage")}
        value={chosen ?? FOLLOW_BROWSER}
        onValueChange={value =>
          save.mutate(value === FOLLOW_BROWSER ? null : value)
        }
        className="gap-3"
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${idPrefix}-browser`} value={FOLLOW_BROWSER} />
          <Label htmlFor={`${idPrefix}-browser`}>
            {t("nextly.userMenu.followBrowser")}
          </Label>
        </div>
        {options.map(option => (
          <div key={option.value} className="flex items-center gap-2">
            <RadioGroupItem
              id={`${idPrefix}-${option.value}`}
              value={option.value}
            />
            <Label
              htmlFor={`${idPrefix}-${option.value}`}
              // Each language named in itself, and read out in itself.
              lang={option.value}
              className={
                option.value === unavailable
                  ? "text-muted-foreground"
                  : undefined
              }
            >
              {option.label}
            </Label>
          </div>
        ))}
      </RadioGroup>
    </FormSection>
  );
}
