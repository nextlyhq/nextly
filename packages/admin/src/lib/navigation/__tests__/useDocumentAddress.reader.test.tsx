/**
 * The admin's links ask the address rule as the signed-in person: a view that
 * draws a document read-only opens for someone who may not update it in any
 * language, and not for someone who may update only some languages, whose
 * default language the view would offer to edit.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({
  update: false,
  updateInDefaultLanguage: false,
}));

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    canAccessCollection: (_slug: string, action: keyof typeof access) =>
      access[action],
  }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: "en" }),
}));
vi.mock("@admin/hooks/queries/useCollections", () => ({
  useEveryNavCollection: () => ({
    data: [{ name: "pages", fields: [{ name: "content", type: "blocks" }] }],
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useEverySingle: () => ({ data: [] }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({
    plugins: [
      {
        documentViews: [
          {
            fieldType: "blocks",
            path: "builder",
            component: "@acme/builder#View",
            opensFirst: "mainField",
            opensForReaders: true,
          },
        ],
      },
    ],
  }),
}));

import { useDocumentAddress } from "../useDocumentAddress";

const PAGE = { kind: "collection", slug: "pages", id: "42" } as const;

function addressAs(update: boolean, updateInDefaultLanguage: boolean): string {
  access.update = update;
  access.updateInDefaultLanguage = updateInDefaultLanguage;
  const { result } = renderHook(() => useDocumentAddress());
  return result.current(PAGE);
}

beforeEach(() => {
  access.update = false;
  access.updateInDefaultLanguage = false;
});

describe("where a link opens, asked as the signed-in person", () => {
  it("opens the view that draws it read-only for someone who may not update it at all", () => {
    expect(addressAs(false, false)).toBe(
      "/admin/collections/pages/42/builder?field=content"
    );
  });

  it("keeps the form for someone who may update only other languages", () => {
    expect(addressAs(true, false)).toBe("/admin/collections/pages/42");
  });

  it("opens the view for someone who may update the default language", () => {
    // CONTROL: the same view, opened to edit.
    expect(addressAs(true, true)).toBe(
      "/admin/collections/pages/42/builder?field=content"
    );
  });
});
