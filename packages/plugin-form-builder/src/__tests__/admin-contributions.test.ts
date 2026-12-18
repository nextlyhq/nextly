import { iconsTheAdminCannotDraw } from "@nextlyhq/plugin-sdk/testing/admin";
import { describe, expect, it } from "vitest";

import { group, select, text } from "nextly";

import {
  submissionExtensionFields,
  submissionsCollection,
} from "../collections/submissions";
import { formBuilder } from "../plugin";
import type { CollectionOverrides } from "../types";

/**
 * The editor as the admin registers it, spelled out rather than imported, so
 * a declaration naming any other component fails here.
 */
const FORM_EDITOR_VIEW = "@nextlyhq/plugin-form-builder/admin#FormBuilderView";

describe("form-builder contributes.admin (P5 dogfood)", () => {
  it("names only icons the admin draws, for the rail and its menu item", () => {
    // A name the admin's icon set lacks is drawn as its fallback, silently.
    expect(iconsTheAdminCannotDraw(formBuilder().plugin)).toEqual([]);
  });

  it("declares standalone main-rail placement with a single Forms identity", () => {
    const { plugin } = formBuilder();
    // Forms lives in the main rail: standalone placement + appearance, and
    // its panel lists its collections, so no menu entry names Forms again —
    // "Forms" must exist exactly once. The one menu entry is the Visitor
    // words screen, below the collections, for whoever may change the words.
    expect(plugin.admin).toMatchObject({
      placement: "standalone",
      after: "media",
      appearance: { icon: "FileText", label: "Forms" },
    });
    expect(plugin.contributes?.admin?.menu).toEqual([
      {
        label: "Visitor words",
        to: "/admin/plugins/nextlyhq-plugin-form-builder/visitor-words",
        icon: "MessageSquare",
        requiredPermission: "edit-form-words",
      },
    ]);
  });

  it("registers no settings component or beforeList injections, and one page: Visitor words", () => {
    // The collection Edit-view override is the single FormBuilderView mount;
    // the old settings-component (a second full builder at /admin/plugins/…),
    // the filter-widget-as-page, and the beforeList injection stay gone. The
    // forms collection's only view entry gives the editor's own pages their
    // addresses, each drawing that same editor, and starts the editor with
    // the panel folded.
    const admin = formBuilder().plugin.contributes?.admin;
    expect(admin?.settings).toBeUndefined();
    // The one page of the plugin's own: the words visitors see, gated on the
    // permission to change them.
    expect(admin?.pages).toEqual([
      {
        path: "visitor-words",
        component: "@nextlyhq/plugin-form-builder/admin#VisitorWordsPage",
        requiredPermission: "edit-form-words",
      },
    ]);
    expect(admin?.views ?? {}).toEqual({
      forms: {
        foldedPanel: true,
        documentViews: [
          { path: "preview", label: "Preview", component: FORM_EDITOR_VIEW },
          { path: "settings", label: "Settings", component: FORM_EDITOR_VIEW },
          {
            path: "notifications",
            label: "Notifications",
            component: FORM_EDITOR_VIEW,
          },
          {
            path: "submissions",
            label: "Submissions",
            component: FORM_EDITOR_VIEW,
          },
        ],
      },
    });
  });

  it("overrides the submissions List view and disables admin creation", () => {
    const collection = submissionsCollection(formBuilder().config);
    expect(collection.admin?.components?.views?.List?.Component).toContain(
      "#SubmissionsView"
    );
    expect(collection.admin?.disableCreate).toBe(true);
  });

  it("emits a curated form.submission.created instead of the PII-bearing entry.* events", () => {
    // Submission records hold submitted answers plus visitor metadata
    // (ipAddress, userAgent). The default entry.* events stay suppressed
    // (record: false) so none of that reaches the outbox; a curated
    // form.submission.created carries only safe metadata (form, submittedAt,
    // status) so subscribers still learn a submission arrived.
    const collection = submissionsCollection(formBuilder().config);
    expect(collection.webhooks).toEqual({
      record: false,
      emit: {
        event: "form.submission.created",
        fields: ["form", "submittedAt", "status"],
      },
    });
  });
});

describe("the fields a host adds to submissions", () => {
  it("are the collection's fields that are not the plugin's own", () => {
    const { config } = formBuilder({
      // Widened to the option's own type: the published type intersects
      // `fields` with the collection config's, which a list of field
      // helpers' results does not meet, though the plugin takes it.
      formSubmissionOverrides: {
        fields: [
          select({
            name: "priority",
            label: "Priority",
            options: [
              { label: "Low", value: "low" },
              { label: "High", value: "high" },
            ],
          }),
          text({ name: "source" }),
          // Kept out of the admin by the host: not shown.
          text({ name: "crmId", admin: { hidden: true } }),
          // Shown only when a condition holds, which the page does not judge.
          text({
            name: "followUp",
            admin: { condition: { field: "priority", equals: "high" } },
          }),
          // Holds fields of its own, one hidden: not shown whole.
          group({
            name: "routing",
            fields: [text({ name: "secret", admin: { hidden: true } })],
          }),
        ],
      } as CollectionOverrides,
    });
    expect(submissionExtensionFields(config)).toEqual([
      { name: "priority", label: "Priority", type: "select" },
      { name: "source", label: "source", type: "text" },
    ]);
  });

  it("are none on a plain install", () => {
    expect(submissionExtensionFields(formBuilder().config)).toEqual([]);
  });
});
