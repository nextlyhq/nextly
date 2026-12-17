/**
 * How the Forms plugin's data goes into an archive (an export, a backup) and
 * comes back out of one (an import, a restore): `contributes.archive`.
 *
 * The plugin keeps no tables of its own: its data is in its collections and
 * its visitor words Single, which core carries, as labelled here.
 *
 * - The forms are content, but for their notification rules, which name the
 *   people who are emailed (`personal`: a rule holds addresses, a sender, a
 *   template and an email provider's id, and no key). A form's captcha site
 *   key sits in its settings and travels with them: it is public, served in
 *   the page that shows the form.
 * - The submissions, the records of the files visitors sent with them, and
 *   the files themselves are personal: an export carries them only when
 *   people are asked for, and a backup always.
 * - What became of each notification sent for a submission, and each
 *   request to send one again, are this site's own records (`runtime`),
 *   which a backup carries back with the submissions and an export never
 *   does.
 * - The visitor words are content, as every Single is.
 *
 * Where a field names another entry by its id without being a relationship,
 * it says so (`references`), so an import that gives the entry a new id
 * gives the field it too.
 *
 * @module archive
 */
import type { PluginArchiveDeclaration } from "@nextlyhq/plugin-sdk";

import { FORM_FILES_SLUG } from "../collections/files";
import {
  SUBMISSION_SENDS_SLUG,
  submissionResendsCollection,
} from "../collections/sends";
import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import type { ResolvedFormBuilderConfig } from "../types";

import { fileAnswers } from "./file-answers";
import { rebuildForms } from "./rebuild";

/** The Forms plugin's archive hook, for the forms and submissions it declares. */
export function formsArchive(
  config: Pick<
    ResolvedFormBuilderConfig,
    "formOverrides" | "formSubmissionOverrides"
  >
): PluginArchiveDeclaration {
  const forms = config.formOverrides.slug;
  const submissions = config.formSubmissionOverrides.slug;
  const media = { collection: "media" };
  return {
    collections: {
      [forms]: {
        label: "content",
        fields: { notifications: "personal" },
      },
      [submissions]: {
        label: "personal",
        references: { data: fileAnswers },
      },
      [FORM_UPLOADS_SLUG]: {
        label: "personal",
        references: {
          file: { collection: FORM_FILES_SLUG },
          media,
          form: { collection: forms },
          submission: { collection: submissions },
        },
      },
      [FORM_FILES_SLUG]: {
        label: "personal",
        references: { form: { collection: forms }, movedFrom: media },
      },
      [SUBMISSION_SENDS_SLUG]: {
        label: "runtime",
        keptInBackups: true,
        references: {
          submission: { collection: submissions },
          form: { collection: forms },
        },
      },
      [submissionResendsCollection().slug]: {
        label: "runtime",
        keptInBackups: true,
        references: { submission: { collection: submissions } },
      },
    },
    rebuild: (ctx, imported) =>
      rebuildForms(ctx, imported, { forms, submissions }),
  };
}
