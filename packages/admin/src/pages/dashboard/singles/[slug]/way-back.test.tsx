/**
 * Every way back from a Single's page leads where the reader may go: Cancel on
 * the editor and the link under each error. The Singles list of the schema
 * builder refuses a reader who may not change the schema, so for them, and
 * while the workspace answer has not arrived, both lead to the Dashboard;
 * a reader who may change the schema goes back to the Singles list.
 *
 * The plausible broken page leaves Cancel and the links on the builder's list,
 * which ends a non-changer's click on "You don't have access to this page".
 * The form is replaced by one that hands up its Cancel; the page's wiring is
 * the code under test.
 *
 * @module pages/dashboard/singles/[slug]/way-back.test
 */

import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseApiError } from "@admin/lib/api/parseApiError";

import { renderWithProviders } from "../../../../__tests__/utils";

type Query = { data: unknown; isLoading: boolean; error: Error | null };

let schemaQuery: Query;
let documentQuery: {
  document: unknown;
  isLoading: boolean;
  error: Error | null;
  sourceDoc: unknown;
  isNonDefaultLocale: boolean;
};

/** What the server's workspace answer says of the reader, and where the page navigated. */
const state = vi.hoisted(() => ({
  workspace: {} as { showBuilder?: boolean; mayChangeSchema?: boolean },
  cancel: undefined as undefined | (() => void),
  navigatedTo: [] as string[],
}));

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => state.workspace,
}));
vi.mock("@admin/lib/navigation", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/navigation")>()),
  navigateTo: (to: string) => {
    state.navigatedTo.push(to);
  },
}));
vi.mock("@admin/components/features/singles", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/components/features/singles")>();
  return {
    ...actual,
    SingleForm: ({ onCancel }: { onCancel?: () => void }) => {
      state.cancel = onCancel;
      return null;
    },
  };
});
vi.mock("@admin/hooks/queries/useSingles", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/hooks/queries/useSingles")>();
  return {
    ...actual,
    useSingleSchema: () => schemaQuery,
    useUpdateSingleDocument: () => ({
      mutateAsync: vi.fn(),
      isPending: false,
    }),
  };
});
vi.mock("@admin/hooks/queries/useSingleEditorDocument", () => ({
  useSingleEditorDocument: () => documentQuery,
}));
vi.mock("@admin/components/features/releases/ScheduledReleaseBanner", () => ({
  ScheduledReleaseBanner: () => null,
}));
vi.mock("@admin/components/features/releases/ScheduleDocumentAction", () => ({
  useScheduleDocumentAction: () => ({ dialog: null, contributed: null }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: undefined, enabled: false }),
}));
vi.mock("@admin/hooks/useEditorLocale", () => ({
  useEditorLocale: () => ({
    locale: undefined,
    changeLocale: vi.fn(),
    resetLocale: vi.fn(),
    seedFromLocale: vi.fn(),
    clearSeed: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/useTranslationMode", () => ({
  useTranslationMode: () => ({
    translateFrom: undefined,
    enterTranslationMode: vi.fn(),
    exitTranslationMode: vi.fn(),
  }),
}));

import SingleEditPage from "./index";

const SCHEMA_CHANGER = { showBuilder: true, mayChangeSchema: true };
const NON_CHANGER = { showBuilder: true, mayChangeSchema: false };

beforeEach(() => {
  state.workspace = {};
  state.cancel = undefined;
  state.navigatedTo = [];
  schemaQuery = {
    data: { slug: "home", label: "Home", fields: [], status: true },
    isLoading: false,
    error: null,
  };
  documentQuery = {
    document: { id: "home-row", _rev: "3" },
    isLoading: false,
    error: null,
    sourceDoc: undefined,
    isNonDefaultLocale: false,
  };
});

describe("Cancel on a Single's editor", () => {
  it.each([
    ["a reader who may not change the schema", NON_CHANGER, "/admin"],
    ["a reader whose answer has not arrived", {}, "/admin"],
    [
      "a reader who may change the schema",
      SCHEMA_CHANGER,
      "/admin/builder/singles",
    ],
  ] as const)("goes back where %s may go", (_who, workspace, to) => {
    state.workspace = workspace;
    renderWithProviders(<SingleEditPage params={{ slug: "home" }} />);

    expect(state.cancel).toBeTypeOf("function");
    state.cancel?.();
    expect(state.navigatedTo).toEqual([to]);
  });
});

describe("the way back under a Single that fails to load", () => {
  it.each([
    [
      "a reader who may not change the schema",
      NON_CHANGER,
      "/admin",
      "← Back to Dashboard",
    ],
    [
      "a reader who may change the schema",
      SCHEMA_CHANGER,
      "/admin/builder/singles",
      "← Back to Singles",
    ],
  ] as const)("leads %s where they may go", (_who, workspace, href, words) => {
    state.workspace = workspace;
    documentQuery.error = parseApiError(
      { error: { code: "FORBIDDEN", message: "No.", requestId: "r1" } },
      403
    );

    renderWithProviders(<SingleEditPage params={{ slug: "home" }} />);

    const back = screen.getByRole("link", { name: words });
    expect(back.getAttribute("href")).toBe(href);
  });
});
