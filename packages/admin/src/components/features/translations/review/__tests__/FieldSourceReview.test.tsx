/**
 * The review of an out-of-date field where it is translated: only the requests
 * are replaced.
 *
 * The plausible broken reviews: one that reads every field's change as the page
 * opens; one that shows what it read before while it reads again; one that
 * keeps against anything but what it showed; one that keeps a translation the
 * person has since changed; one that shows an empty earlier version where none
 * was kept; and one that leaves the keyboard nowhere.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import userEvent from "@testing-library/user-event";
import { FormProvider, useForm, type UseFormReturn } from "react-hook-form";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";
import { toast } from "@admin/components/ui";
import { protectedApi } from "@admin/lib/api/protectedApi";
import type { SourceChange } from "@admin/services/sourceReviewApi";

import {
  FieldSourceReview,
  type FieldSourceReviewProps,
} from "../FieldSourceReview";

const ENGLISH = { code: "en", label: "English", rtl: false };
const SPANISH = { code: "es", label: "Spanish", rtl: false };
const VALUE = "a".repeat(64);
const SOURCE = "b".repeat(64);

const CHANGE: SourceChange = {
  available: true,
  sourceLocale: "en",
  before: "The quick fox",
  after: "The slow fox",
  valueFingerprint: VALUE,
  sourceFingerprint: SOURCE,
};

const get = vi.spyOn(protectedApi, "get");
const post = vi.spyOn(protectedApi, "post");
const said = vi.spyOn(toast, "success");
const refused = vi.spyOn(toast, "error");
const focusField = vi.fn();
const reload = vi.fn();

const ENTRY = { kind: "collection", slug: "authors", id: "a 1" } as const;

/** The harness's field: its name in the form, and the form's stored values. */
interface HarnessField {
  name?: string;
  defaults?: Record<string, unknown>;
}

/** What a test may hand the harness, beside the review's own props. */
interface HarnessOptions extends HarnessField {
  /** Hands the harness's form to the test, for a change from elsewhere. */
  bind?: (form: UseFormReturn<Record<string, unknown>>) => void;
}

type HarnessProps = Partial<FieldSourceReviewProps> & HarnessOptions;

function Harness({
  name = "bio",
  defaults = { bio: "El zorro rápido" },
  bind,
  ...props
}: HarnessProps) {
  const form = useForm<Record<string, unknown>>({ defaultValues: defaults });
  useEffect(() => {
    bind?.(form);
  }, [bind, form]);
  return (
    <FormProvider {...form}>
      <input aria-label="Biography" {...form.register(name)} />
      <FieldSourceReview
        document={ENTRY}
        field={{ name, label: "Biography" }}
        target={SPANISH}
        languageOf={code =>
          code === "en" ? ENGLISH : { code, label: code, rtl: false }
        }
        origin="person"
        readOnly={false}
        isSaving={false}
        focusField={focusField}
        reload={reload}
        {...props}
      />
    </FormProvider>
  );
}

const render = (props: HarnessProps = {}) =>
  renderWithProviders(<Harness {...props} />);
const toggle = () =>
  screen.getByRole("button", { name: "What changed: Biography" });
const keep = () =>
  screen.queryByRole("button", { name: "Keep current: Biography" });
const edit = () => screen.queryByRole("button", { name: "Edit: Biography" });
/** Opens the review, and the group it is drawn in. */
async function open(props: HarnessProps = {}) {
  render(props);
  await userEvent.click(toggle());
  return within(
    await screen.findByRole("group", { name: "Out of date: Biography" })
  );
}

beforeEach(() => {
  for (const mock of [get, post, said, refused, focusField, reload]) {
    mock.mockReset();
  }
  said.mockReturnValue("");
  refused.mockReturnValue("");
  get.mockResolvedValue(CHANGE);
  post.mockResolvedValue({ message: "Translation kept as it is." });
  reload.mockResolvedValue({});
});

describe("an out-of-date field's review", () => {
  it("reads nothing until it is opened, then shows what changed", async () => {
    render();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(get).not.toHaveBeenCalled();

    await userEvent.click(toggle());

    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    const review = within(
      await screen.findByRole("group", { name: "Out of date: Biography" })
    );
    expect(get).toHaveBeenCalledWith(
      "/collections/authors/entries/a%201/source-change?locale=es&field=bio"
    );
    expect(review.getByText("quick")).toBeInTheDocument();
    expect(review.getByText("slow")).toBeInTheDocument();
    expect(review.getByText("El zorro rápido")).toBeInTheDocument();
    expect(review.getByText("Last edited by a person.")).toBeInTheDocument();
  });

  it("asks a Single by its slug alone", async () => {
    await open({ document: { kind: "single", slug: "home" } });
    expect(get).toHaveBeenCalledWith(
      "/singles/home/source-change?locale=es&field=bio"
    );
  });

  it("reads again each time it is opened, showing nothing read before", async () => {
    await open();
    await userEvent.click(toggle());
    expect(
      screen.queryByRole("group", { name: "Out of date: Biography" })
    ).toBeNull();
    const MOVED = "c".repeat(64);
    let answer!: (value: unknown) => void;
    get.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    await userEvent.click(toggle());

    // While it reads again, neither the old source nor keeping against it.
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading what changed…"
    );
    expect(
      screen.queryByRole("group", { name: "Out of date: Biography" })
    ).toBeNull();
    expect(keep()).toBeNull();

    answer({
      ...CHANGE,
      after: "The slow red fox",
      sourceFingerprint: MOVED,
    });
    const review = within(
      await screen.findByRole("group", { name: "Out of date: Biography" })
    );
    expect(review.getByText(/red/)).toBeInTheDocument();
    await userEvent.click(keep()!);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/collections/authors/entries/a%201/keep-current",
        expect.objectContaining({ sourceFingerprint: MOVED })
      )
    );
  });

  it("says a failed read on opening again, not what was read before", async () => {
    await open();
    await userEvent.click(toggle());
    get.mockRejectedValueOnce(new Error("The server is away."));
    await userEvent.click(toggle());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server is away."
    );
    expect(
      screen.queryByRole("group", { name: "Out of date: Biography" })
    ).toBeNull();
    expect(keep()).toBeNull();
  });

  it("says while it loads, and lets a failed load be tried again", async () => {
    get.mockRejectedValueOnce(new Error("The server is away."));
    render();
    await userEvent.click(toggle());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server is away."
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("group", { name: "Out of date: Biography" })
    ).toBeInTheDocument();
  });

  it("goes to the field to edit it", async () => {
    await open();
    await userEvent.click(edit()!);
    expect(focusField).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("offers a reader who may not write neither choice", async () => {
    await open({ readOnly: true });
    expect(keep()).toBeNull();
    expect(edit()).toBeNull();
  });
});

describe("keeping the translation", () => {
  it("keeps against what was shown, then reads the document again", async () => {
    await open();
    await userEvent.click(keep()!);

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith(
      "/collections/authors/entries/a%201/keep-current",
      {
        locale: "es",
        field: "bio",
        valueFingerprint: VALUE,
        sourceFingerprint: SOURCE,
      }
    );
    expect(said).toHaveBeenCalledWith("Biography kept as it is.");
    // Before the mark and the review go, the keyboard is on the field.
    expect(focusField.mock.invocationCallOrder[0]).toBeLessThan(
      reload.mock.invocationCallOrder[0]!
    );
  });

  it("tells a page that moves on once the document is read again", async () => {
    const onKept = vi.fn();
    await open({ onKept });
    await userEvent.click(keep()!);

    await waitFor(() => expect(onKept).toHaveBeenCalledOnce());
    // The read comes first: what the page shows next is the document as it
    // now stands, its translation marked as reviewed.
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reload.mock.invocationCallOrder[0]).toBeLessThan(
      onKept.mock.invocationCallOrder[0]!
    );
  });

  it("tells it even where the read again fails, since the translation was kept", async () => {
    const onKept = vi.fn();
    reload.mockRejectedValue(new Error("The server is away."));
    await open({ onKept });
    await userEvent.click(keep()!);

    await waitFor(() => expect(onKept).toHaveBeenCalledOnce());
  });

  it("says why it was refused, and shows the source as it now is", async () => {
    post.mockRejectedValue(new Error("The source changed."));
    get
      .mockResolvedValueOnce(CHANGE)
      .mockResolvedValue({ ...CHANGE, after: "The slow red fox" });
    const review = await open();
    await userEvent.click(keep()!);

    await waitFor(() =>
      expect(refused).toHaveBeenCalledWith("The source changed.")
    );
    expect(await review.findByText(/red/)).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(focusField).not.toHaveBeenCalled();
  });

  it("offers nothing against what it was refused over while it reads again", async () => {
    post.mockRejectedValue(new Error("The source changed."));
    let answer!: (value: unknown) => void;
    get
      .mockResolvedValueOnce(CHANGE)
      .mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    await open();
    await userEvent.click(keep()!);
    await waitFor(() =>
      expect(refused).toHaveBeenCalledWith("The source changed.")
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));

    // Refused, and the source not yet read again: keeping waits.
    expect(keep()).toHaveAttribute("aria-disabled", "true");
    expect(edit()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(keep()!);
    expect(post).toHaveBeenCalledTimes(1);

    answer({ ...CHANGE, after: "The slow red fox" });
    await waitFor(() => expect(keep()).not.toHaveAttribute("aria-disabled"));
  });

  it.each([
    ["its own value", { sourceFingerprint: SOURCE }],
    ["its source", { valueFingerprint: VALUE }],
  ])(
    "is not offered where the server named nothing of %s",
    async (_of, named) => {
      get.mockResolvedValue({
        available: false,
        reason: "not-kept",
        sourceLocale: "en",
        after: "The slow fox",
        ...named,
      });
      await open();
      expect(keep()).toBeNull();
      expect(edit()).not.toBeNull();
    }
  );

  it("waits while what is shown moves, then keeps against the read that names it", async () => {
    const VALUE2 = "c".repeat(64);
    let form: UseFormReturn<Record<string, unknown>> | undefined;
    let answer!: (value: unknown) => void;
    get
      .mockResolvedValueOnce(CHANGE)
      .mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    const review = await open({ bind: made => (form = made) });

    // Another client's change reaches the form while the review is open.
    act(() => form!.reset({ bio: "Otro cliente" }));

    // Keeping waits: what it would keep is not what is shown.
    expect(keep()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(keep()!);
    expect(post).not.toHaveBeenCalled();

    // The read again names the translation as it now stands.
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    act(() => answer({ ...CHANGE, valueFingerprint: VALUE2 }));
    await waitFor(() => expect(keep()).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(keep()!);
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    expect(post).toHaveBeenCalledWith(
      "/collections/authors/entries/a%201/keep-current",
      {
        locale: "es",
        field: "bio",
        valueFingerprint: VALUE2,
        sourceFingerprint: SOURCE,
      }
    );
    expect(review.getByText("Otro cliente")).toBeInTheDocument();
  });

  it("is not offered over a translation being changed, and says what a save does", async () => {
    const review = await open();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Biography" }),
      "!"
    );

    expect(keep()).toBeNull();
    expect(
      screen.getByText(
        "You've changed this translation. Saving it marks it up to date."
      )
    ).toBeInTheDocument();
    // The stored text, not what is being typed over it.
    expect(review.getByText("El zorro rápido")).toBeInTheDocument();
  });

  it("shows the stored text of a field the form keeps nested", async () => {
    const review = await open({
      name: "seo.title",
      defaults: { seo: { title: "El zorro guardado" } },
    });
    await userEvent.type(
      screen.getByRole("textbox", { name: "Biography" }),
      "!"
    );

    // Read through the field's path, not as one key of the stored values.
    expect(review.getByText("El zorro guardado")).toBeInTheDocument();
  });

  it("does nothing while the page saves", async () => {
    await open({ isSaving: true });
    expect(keep()).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(keep()!);
    expect(post).not.toHaveBeenCalled();
  });

  it("is sent once while it is on its way", async () => {
    let answer!: (value: unknown) => void;
    post.mockReturnValue(new Promise(resolve => (answer = resolve)));
    await open();
    await userEvent.click(keep()!);
    await waitFor(() =>
      expect(keep()).toHaveAttribute("aria-disabled", "true")
    );
    await userEvent.click(keep()!);
    expect(post).toHaveBeenCalledTimes(1);
    answer({});
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
});

describe("a source that can't be shown", () => {
  it("shows the source now and says the earlier version isn't available", async () => {
    get.mockResolvedValue({
      available: false,
      reason: "unknown-origin",
      sourceLocale: "en",
      after: "The slow fox",
      valueFingerprint: VALUE,
      sourceFingerprint: SOURCE,
    });
    const review = await open();
    expect(
      review.getByText("The earlier version isn't available.")
    ).toBeInTheDocument();
    expect(review.getByText("The slow fox")).toBeInTheDocument();
    expect(keep()).not.toBeNull();
  });

  it("tells an earlier version that was empty from one that wasn't kept", async () => {
    get.mockResolvedValue({ ...CHANGE, before: null });
    const review = await open();
    expect(
      review.queryByText("The earlier version isn't available.")
    ).toBeNull();
    expect(review.getByText("Empty")).toBeInTheDocument();
  });

  it.each([
    [
      { available: false, reason: "original" },
      "This was written in its own language, so it has no source to compare with.",
    ],
    [
      {
        available: false,
        reason: "source-language-removed",
        sourceLocale: "fr",
      },
      "This was translated from a language the site no longer has (fr).",
    ],
  ] as [SourceChange, string][])("says so: %o", async (change, words) => {
    get.mockResolvedValue(change);
    render();
    await userEvent.click(toggle());
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Out of date: Biography" })
    ).toBeNull();
  });
});

describe("a text inside a container", () => {
  /** A slide's caption: placed by its row in the form, kept by its row's id. */
  const CAPTION = {
    name: "slides.1.caption",
    defaults: { slides: [{ caption: "Uno" }, { caption: "El zorro" }] },
    recordPath: "slides#r2.caption",
  };

  it("is read and kept by the path its record is kept by", async () => {
    const review = await open(CAPTION);

    expect(get).toHaveBeenCalledWith(
      "/collections/authors/entries/a%201/source-change?locale=es&field=slides%23r2.caption"
    );
    // The text shown is the form's, read at its place there.
    expect(review.getByText("El zorro")).toBeInTheDocument();
    await userEvent.click(keep()!);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/collections/authors/entries/a%201/keep-current",
        {
          locale: "es",
          field: "slides#r2.caption",
          valueFingerprint: VALUE,
          sourceFingerprint: SOURCE,
        }
      )
    );
  });
});

describe("where the text shown came from", () => {
  it("says what the read names, a held draft's, over what the page has", async () => {
    get.mockResolvedValue({ ...CHANGE, origin: "machine" });
    const review = await open({ origin: "person" });

    expect(
      review.getByText("Machine translated. Not edited by a person.")
    ).toBeInTheDocument();
    expect(review.queryByText("Last edited by a person.")).toBeNull();
  });

  it("says it isn't known where the read names no record", async () => {
    get.mockResolvedValue({ ...CHANGE, origin: null });
    const review = await open({ origin: "person" });

    expect(
      review.getByText("It isn't known whether a person edited this.")
    ).toBeInTheDocument();
    expect(review.queryByText("Last edited by a person.")).toBeNull();
  });

  it("keeps the page's word where an older server names none", async () => {
    const review = await open({ origin: "person" });

    expect(review.getByText("Last edited by a person.")).toBeInTheDocument();
  });
});
