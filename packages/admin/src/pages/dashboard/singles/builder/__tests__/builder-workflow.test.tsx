/**
 * A Builder Single's save that both applies a field and changes its review workflow: the apply is
 * judged with the workflow the Single stores, so where that one fell back the settings write goes
 * first and the fields are applied under the new choice; otherwise the fields are applied first,
 * as every save does. The plausible broken page: one fixed order for both, which leaves a Single
 * whose workflow fell back unable to save a field with a new choice, or reorders every save.
 */
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import { RestartProvider } from "@admin/context/RestartContext";
import type { ApiSingle } from "@admin/types/entities";

import { candidatesAnswer } from "@admin/components/features/schema-builder/builder-settings-modal/__tests__/workflow-fixtures";

import SingleBuilderEditPage from "../[slug]";

/** As the registry row reads: the slug it names, history with the drafts the workflow keeps. */
const HOME = {
  id: "single_home",
  slug: "home",
  label: "Home",
  tableName: "single_home",
  source: "ui",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  status: true,
  versions: { enabled: true, drafts: { enabled: true }, maxPerDoc: 50 },
  workflow: "review",
  workflowFallback: null,
  fields: [
    {
      name: "intro",
      label: "Intro",
      type: "text",
      required: false,
      unique: false,
      index: false,
    },
  ],
} as unknown as ApiSingle;

let loaded: ApiSingle = HOME;
const updateSingle = vi.fn();

vi.mock("@admin/hooks/queries", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries")>()),
  useSingleSchema: () => ({ data: loaded, isLoading: false, error: null }),
  useUpdateSingle: () => ({ mutate: updateSingle, isPending: false }),
  useFieldGroups: () => ({ data: { items: [], meta: {} }, isLoading: false }),
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/services/workflowApi", () => ({
  listWorkflowCandidates: async () => candidatesAnswer(),
}));
// The definition file's mirror, recorded among the save's writes.
vi.mock("@admin/services/schemaFileApi", () => ({
  schemaFileApi: {
    writeSingle: vi.fn(async () => {
      writes.push("mirror");
    }),
  },
}));

/** The preview of a save that adds a field. */
const FIELD_CHANGE = {
  hasChanges: true,
  hasDestructiveChanges: false,
  classification: "safe",
  changes: { added: [], removed: [], changed: [], unchanged: [] },
  warnings: [],
  interactiveFields: [],
  ddlPreview: [],
  schemaVersion: 4,
  renamed: [],
};

/** The writes a save made, in the order they landed: its settings write, its apply, the mirror. */
const writes: string[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  loaded = HOME;
  writes.length = 0;
  updateSingle.mockReset();
  // The settings write lands a moment later, as a request answers it.
  updateSingle.mockImplementation(
    (_: unknown, options?: { onSuccess?: () => void }) => {
      setTimeout(() => {
        writes.push("settings");
        options?.onSuccess?.();
      }, 0);
    }
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/singles/schema/home/preview")) {
        return Promise.resolve(json(FIELD_CHANGE));
      }
      if (url.endsWith("/singles/schema/home/apply")) {
        writes.push("apply");
        return Promise.resolve(
          json({ message: "Applied", newSchemaVersion: 5 })
        );
      }
      return Promise.resolve(
        json(
          {
            error: {
              code: "NOT_FOUND",
              message: `No stub for ${url}`,
              requestId: "stub",
            },
          },
          404
        )
      );
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderSingle() {
  render(
    <RestartProvider>
      <SingleBuilderEditPage params={{ slug: "home" }} />
    </RestartProvider>
  );
  return userEvent.setup();
}

/**
 * Adds a field and chooses `choice` in the settings, then confirms the save's review: the save
 * that both applies a field and writes the settings.
 */
async function saveFieldAndWorkflow(choice: string) {
  const user = renderSingle();
  (await screen.findByTestId("field-row-intro")).focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: /advanced/i }));
  const select = within(dialog).getByRole("combobox", {
    name: "Review workflow",
  });
  await waitFor(() =>
    expect(within(select).getByRole("option", { name: /Menu sign-off/ }))
  );
  await user.selectOptions(select, choice);
  await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
  await user.click(screen.getByRole("button", { name: /^save/i }));
  const review = await screen.findByRole("alertdialog");
  await user.click(
    within(review).getByRole("button", { name: /apply and restart/i })
  );
}

describe("a Builder Single's save of a field with a change of its review workflow", () => {
  it("writes the workflow before the field apply where the stored one fell back, as the apply is judged with the stored one", async () => {
    loaded = {
      ...HOME,
      workflow: null,
      workflowFallback: {
        kind: "single",
        slug: "home",
        workflow: "review",
        reason: "cannot-attach",
        why: "its drafts cannot hold a password field.",
      },
    } as unknown as ApiSingle;
    await saveFieldAndWorkflow("No workflow");

    await waitFor(() =>
      expect(writes).toEqual(["settings", "apply", "mirror"])
    );
    expect(updateSingle).toHaveBeenCalledTimes(1);
    expect(updateSingle.mock.calls[0]?.[0]).toMatchObject({
      slug: "home",
      updates: { workflow: null },
    });
    expect(updateSingle.mock.calls[0]?.[0].updates).not.toHaveProperty(
      "fields"
    );
  });

  it("applies the fields first and then writes the settings where the stored workflow is in force, mirroring the file once the settings landed", async () => {
    await saveFieldAndWorkflow("menu-signoff");

    // The mirror keeps the workflow the file holds, so it waits for the settings write that
    // names the new one.
    await waitFor(() =>
      expect(writes).toEqual(["apply", "settings", "mirror"])
    );
    expect(updateSingle).toHaveBeenCalledTimes(1);
    expect(updateSingle.mock.calls[0]?.[0]).toMatchObject({
      updates: { workflow: "menu-signoff" },
    });
  });

  it("writes a workflow's removal before the field apply, so the fields are judged without it", async () => {
    await saveFieldAndWorkflow("No workflow");

    await waitFor(() =>
      expect(writes).toEqual(["settings", "apply", "mirror"])
    );
    expect(updateSingle).toHaveBeenCalledTimes(1);
    expect(updateSingle.mock.calls[0]?.[0]).toMatchObject({
      updates: { workflow: null },
    });
  });

  it("writes the switches turned back on before the field apply where the workflow fell back for drafts off, keeping the workflow it names", async () => {
    loaded = {
      ...HOME,
      versions: null,
      workflow: null,
      workflowFallback: {
        kind: "single",
        slug: "home",
        workflow: "review",
        reason: "cannot-attach",
        why: "it does not keep drafts: turn on Status and Version history for this Single in the Schema Builder.",
      },
    } as unknown as ApiSingle;
    const user = renderSingle();
    (await screen.findByTestId("field-row-intro")).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.click(
      await screen.findByRole("menuitem", { name: "Duplicate" })
    );
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: /advanced/i }));
    await user.click(
      within(dialog).getByRole("switch", { name: /version history/i })
    );
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
    await user.click(screen.getByRole("button", { name: /^save/i }));
    const review = await screen.findByRole("alertdialog");
    await user.click(
      within(review).getByRole("button", { name: /apply and restart/i })
    );

    // The apply is judged with the stored history, so the switch lands first.
    await waitFor(() =>
      expect(writes).toEqual(["settings", "apply", "mirror"])
    );
    const updates = updateSingle.mock.calls[0]?.[0].updates;
    expect(updates).toMatchObject({ versions: true });
    expect(updates).not.toHaveProperty("workflow");
    expect(updates).not.toHaveProperty("fields");
  });
});
