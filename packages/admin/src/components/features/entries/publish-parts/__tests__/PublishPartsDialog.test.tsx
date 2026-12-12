/**
 * "Choose what to publish": each language, and separately the shared fields, is a choice of its
 * own; what each will do is the server's description of exactly that choice; publishing sends
 * the parts chosen and nothing else; and a refusal is shown beside the part it names.
 *
 * The plausible broken menus: one that publishes every language (what publishing all does), one
 * that always takes the shared fields, one whose sentences describe a different choice from the
 * one sent, and one that reports a refusal only as a toast nobody can match to a part.
 */
import { act, renderHook } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";
import { useSnapshotAutosave } from "@admin/hooks/useSnapshotAutosave";
import { parseApiError } from "@admin/lib/api/parseApiError";
import type {
  PublishPartsChoice,
  PublishPartsResult,
} from "@admin/services/publishParts";

import { PublishPartsDialog } from "../PublishPartsDialog";

import { pressConfirm } from "./press-confirm";

const api = vi.hoisted(() => ({
  publishParts: vi.fn(),
  findByID: vi.fn(),
}));

vi.mock("@admin/services/entryApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/entryApi")>();
  return {
    ...actual,
    entryApi: {
      ...actual.entryApi,
      publishParts: api.publishParts,
      findByID: api.findByID,
    },
  };
});

const LANGUAGES = ["en", "es", "ar"];
const labelOf = (code: string) =>
  ({ en: "English", es: "Spanish", ar: "Arabic" })[code] ?? code;

/** What Spanish's row says, once the server has described it. */
const FIRST_TIME_IN_SPANISH =
  "Goes live for the first time: readers of Spanish see it.";

/**
 * The server's description of `choice`, as the route answers it for a post whose shared fields
 * are live: moving them changes their values, never their published state.
 */
function describing(choice: PublishPartsChoice): PublishPartsResult {
  const locales = choice.locales === "all" ? LANGUAGES : choice.locales;
  return {
    id: "post-1",
    languages: locales.map(locale => ({ locale, outcome: "goes-live" })),
    shared: { changes: false, added: false },
  };
}

function open(initial = { locales: ["es"], shared: false }) {
  return render(
    <PublishPartsDialog
      open
      onOpenChange={() => undefined}
      target={{ kind: "collection", slug: "posts", id: "post-1" }}
      direction="publish"
      languages={LANGUAGES}
      labelOf={labelOf}
      initialChoice={initial}
      sharedPending
    />
  );
}

/** The choices each call to the route was made with, describe or not. */
const calls = () =>
  (
    api.publishParts.mock.calls as [
      string,
      string,
      string,
      PublishPartsChoice,
    ][]
  ).map(([, , direction, choice]) => ({ direction, ...choice }));

beforeEach(() => {
  api.publishParts.mockReset();
  api.findByID.mockReset();
  api.publishParts.mockImplementation(
    (
      _slug: string,
      _id: string,
      _direction: string,
      choice: PublishPartsChoice
    ) => Promise.resolve(describing(choice))
  );
  // A read of every language, for the version the publish is sent with.
  api.findByID.mockResolvedValue({ id: "post-1", _rev: "7" });
});

describe("choosing what to publish", () => {
  it("offers each language and the shared fields as separate choices, opened on the one given", async () => {
    open();

    expect(screen.getByRole("checkbox", { name: "Spanish" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "English" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Arabic" })).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Shared fields" })
    ).not.toBeChecked();
    // What Spanish will do is the server's description of exactly this choice.
    await screen.findByText(FIRST_TIME_IN_SPANISH);
    await waitFor(() =>
      expect(calls().filter(call => call.locales !== "all")).toEqual([
        {
          direction: "publish",
          locales: ["es"],
          shared: false,
          describe: true,
          version: undefined,
        },
      ])
    );
  });

  it("asks again for a choice that adds the shared fields", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText(FIRST_TIME_IN_SPANISH);

    await user.click(screen.getByRole("checkbox", { name: "Shared fields" }));

    await waitFor(() =>
      expect(calls().at(-1)).toMatchObject({
        locales: ["es"],
        shared: true,
        describe: true,
      })
    );
  });

  it("publishes the parts chosen and no others, with the version just read", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText(FIRST_TIME_IN_SPANISH);
    await user.click(screen.getByRole("checkbox", { name: "Arabic" }));

    await pressConfirm(
      screen.getByRole("button", { name: "Publish selected" })
    );

    await waitFor(() =>
      expect(calls().filter(call => call.describe !== true)).toEqual([
        {
          direction: "publish",
          locales: ["es", "ar"],
          shared: false,
          version: "7",
        },
      ])
    );
  });

  it("offers nothing to publish when no part is chosen", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText(FIRST_TIME_IN_SPANISH);
    const publish = screen.getByRole("button", { name: "Publish selected" });
    await waitFor(() => expect(publish).toBeEnabled());

    await user.click(screen.getByRole("checkbox", { name: "Spanish" }));

    expect(publish).toBeDisabled();
  });

  it("shows a refusal beside the part it names, and keeps the dialog open", async () => {
    const refusal = parseApiError(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed.",
          requestId: "r1",
          data: {
            errors: [
              {
                path: "es",
                locale: "es",
                code: "NOT_APPROVED",
                message: 'The "es" language has no current approval.',
              },
            ],
          },
        },
      },
      400
    );
    api.publishParts.mockImplementation(
      (
        _slug: string,
        _id: string,
        _direction: string,
        choice: PublishPartsChoice
      ) =>
        choice.describe === true
          ? Promise.resolve(describing(choice))
          : Promise.reject(refusal)
    );
    open();
    await screen.findByText(FIRST_TIME_IN_SPANISH);

    await pressConfirm(
      screen.getByRole("button", { name: "Publish selected" })
    );

    const spanish = screen.getByRole("checkbox", { name: "Spanish" });
    await waitFor(() =>
      expect(spanish).toHaveAccessibleDescription(/has no current approval/)
    );
    // In the status text colour that reads at AA in both schemes, not the
    // destructive action's red, which is lighter than text may be.
    expect(screen.getByText(/has no current approval/)).toHaveClass(
      "text-danger-text"
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
  it("shows a refusal naming a field rather than a part, with the field's name", async () => {
    const refusal = parseApiError(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed.",
          requestId: "r2",
          data: {
            errors: [
              {
                path: "slug",
                code: "UNIQUE_VALUE_REQUIRED_IN_LANGUAGE",
                message: "Another entry already uses this value in Spanish.",
              },
            ],
          },
        },
      },
      400
    );
    api.publishParts.mockImplementation(
      (
        _slug: string,
        _id: string,
        _direction: string,
        choice: PublishPartsChoice
      ) =>
        choice.describe === true
          ? Promise.resolve(describing(choice))
          : Promise.reject(refusal)
    );
    open();
    await screen.findByText(FIRST_TIME_IN_SPANISH);

    await pressConfirm(
      screen.getByRole("button", { name: "Publish selected" })
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "slug: Another entry already uses this value in Spanish."
    );
    expect(alert).toHaveClass("text-danger-text");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
  it("publishes only once the editor's recordings on their way have landed", async () => {
    // The editor's recording of this entry, sent and not yet answered.
    const DOC = "collection:posts:post-1";
    let land: () => void = () => undefined;
    const record = vi.fn(
      () =>
        new Promise<{ updatedAt: string }>(resolve => {
          land = () => resolve({ updatedAt: "2026-11-17T05:00:00.000Z" });
        })
    );
    const recorder = renderHook(() =>
      useSnapshotAutosave({
        identity: `${DOC}:`,
        document: DOC,
        save: record,
        debounceMs: 1,
      })
    );
    act(() => recorder.result.current.schedule());
    await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    render(
      <PublishPartsDialog
        open
        onOpenChange={() => undefined}
        target={{ kind: "collection", slug: "posts", id: "post-1" }}
        direction="publish"
        languages={LANGUAGES}
        labelOf={labelOf}
        initialChoice={{ locales: ["es"], shared: false }}
        shown={() => ({ version: undefined, recordings: DOC })}
      />
    );
    await screen.findByText(FIRST_TIME_IN_SPANISH);
    const moves = () => calls().filter(call => call.describe !== true);

    await pressConfirm(
      screen.getByRole("button", { name: "Publish selected" })
    );
    await new Promise(resolve => setTimeout(resolve, 100));

    // Held while the recording is on its way: it could land after the publish.
    expect(moves()).toEqual([]);

    await act(async () => land());

    await waitFor(() =>
      expect(moves()).toEqual([
        expect.objectContaining({
          direction: "publish",
          locales: ["es"],
          shared: false,
        }),
      ])
    );
    recorder.unmount();
  });
});
