/**
 * The media picker's drop area: files dropped on it go through the same
 * upload queue as the library's, are listed in the same tray under it, and
 * the picker hears about them once, when the whole batch has finished, so it
 * selects them together rather than one by one.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { filesDrag } from "@admin/__tests__/helpers/file-drag";
import { renderWithProviders } from "@admin/__tests__/utils";

const api = vi.hoisted(() => ({ uploadMedia: vi.fn() }));
vi.mock("@admin/services/mediaApi", () => ({
  uploadMedia: (...a: unknown[]) => api.uploadMedia(...a),
}));

import { MediaUploadDropzone } from "../MediaUploadDropzone";

let answers: Array<{ file: File; resolve: (media: unknown) => void }> = [];

beforeEach(() => {
  vi.clearAllMocks();
  answers = [];
  api.uploadMedia.mockImplementation(
    (file: File) =>
      new Promise(resolve => {
        answers.push({ file, resolve });
      })
  );
});

function png(name: string): File {
  return new File(["x"], name, { type: "image/png" });
}

describe("the media picker's drop area", () => {
  it("lists the drop in the tray and reports the batch once, when it has all finished", async () => {
    const onUploadComplete = vi.fn();
    renderWithProviders(
      <MediaUploadDropzone
        onUploadComplete={onUploadComplete}
        activeFolderId="f1"
      />
    );
    const target = screen.getByRole("button", { name: /^Upload files\./ });
    const files = [png("a.png"), png("b.png"), png("c.png"), png("d.png")];
    const drag = filesDrag(files);

    fireEvent.dragEnter(target, drag);
    await screen.findByText("Drop files here...");
    fireEvent.drop(target, drag);

    const tray = await screen.findByRole("region", { name: "Uploads" });
    expect(within(tray).getAllByRole("listitem")).toHaveLength(4);
    await waitFor(() => expect(answers).toHaveLength(3));
    expect(api.uploadMedia).toHaveBeenCalledWith(
      files[0],
      expect.any(Function),
      "f1",
      undefined
    );

    for (let answered = 0; answered < 4; answered += 1) {
      await waitFor(() => expect(answers.length).toBeGreaterThan(answered));
      const { file, resolve } = answers[answered];
      act(() => resolve({ id: `id-${file.name}`, filename: file.name }));
      await waitFor(() =>
        expect(within(tray).getAllByText("Done")).toHaveLength(answered + 1)
      );
      // Nothing is reported while files are still moving.
      if (answered < 3) expect(onUploadComplete).not.toHaveBeenCalled();
    }

    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1));
    expect(
      onUploadComplete.mock.calls[0][0].map((m: { id: string }) => m.id)
    ).toEqual(["id-a.png", "id-b.png", "id-c.png", "id-d.png"]);
  });

  it("under an image filter, takes any image type and refuses what is not an image", async () => {
    // A picker for an image field passes `accept="image/*"`. The filter is
    // the whole family: an install may take an image type this build does
    // not list, and the server, not this list, is the authority on it.
    renderWithProviders(
      <MediaUploadDropzone onUploadComplete={vi.fn()} accept="image/*" />
    );
    const target = screen.getByRole("button", { name: /^Upload files\./ });
    const heic = new File(["x"], "photo.heic", { type: "image/heic" });
    // The control: a format the server takes, but not under this filter.
    const brief = new File(["x"], "brief.pdf", { type: "application/pdf" });
    const drag = filesDrag([heic, brief]);

    fireEvent.dragEnter(target, drag);
    // Mixed, so the drag already says some of it can't be taken here.
    await screen.findByText("Some of these files can't be uploaded here");
    fireEvent.drop(target, drag);

    const tray = await screen.findByRole("region", { name: "Uploads" });
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0].file.name).toBe("photo.heic");
    const briefRow = within(tray)
      .getAllByRole("listitem")
      .find(item => within(item).queryByText("brief.pdf") !== null);
    expect(
      within(briefRow as HTMLElement).getByText("File type is not supported")
    ).toBeVisible();
  });

  it("draws a dragged file the browser gives no type as one it may take, not as refused", async () => {
    renderWithProviders(<MediaUploadDropzone onUploadComplete={vi.fn()} />);
    const target = screen.getByRole("button", { name: /^Upload files\./ });
    // During a drag the browser shows each item's type and nothing of its
    // name, and reports no type for a format its platform does not register,
    // a web font on many. Such an item can only be judged once dropped.
    const font = new File(["x"], "brand.woff2", { type: "" });

    fireEvent.dragEnter(target, filesDrag([font]));
    expect(await screen.findByText("Drop files here...")).toBeVisible();
    expect(
      screen.queryByText("Some of these files can't be uploaded here")
    ).toBeNull();

    // The control: an item whose type the drop refuses is drawn as refused.
    fireEvent.dragLeave(target, filesDrag([font]));
    const program = new File(["x"], "setup.exe", {
      type: "application/x-msdownload",
    });
    fireEvent.dragEnter(target, filesDrag([program]));
    expect(
      await screen.findByText("Some of these files can't be uploaded here")
    ).toBeVisible();
  });

  it("holds no control inside its one button, with the file input beside it", () => {
    const { container } = renderWithProviders(
      <MediaUploadDropzone onUploadComplete={vi.fn()} />
    );
    const target = screen.getByRole("button", { name: /^Upload files\./ });
    // A control inside a button is nested interaction, which assistive
    // technology can't reach: the input sits next to the target instead.
    expect(target.querySelector("input, button, a, select, textarea")).toBe(
      null
    );
    expect(container.querySelector('input[type="file"]')).not.toBe(null);
  });

  it("reports the batch in the order the files were dropped, whatever order they finish in", async () => {
    const onUploadComplete = vi.fn();
    renderWithProviders(
      <MediaUploadDropzone onUploadComplete={onUploadComplete} />
    );
    const target = screen.getByRole("button", { name: /^Upload files\./ });
    const files = [png("a.png"), png("b.png"), png("c.png")];
    const drag = filesDrag(files);

    fireEvent.dragEnter(target, drag);
    await screen.findByText("Drop files here...");
    fireEvent.drop(target, drag);
    await waitFor(() => expect(answers).toHaveLength(3));

    // The last file dropped finishes first and the first finishes last: a
    // picker taking the last of the batch must still get the last dropped.
    for (const index of [2, 1, 0]) {
      const { file, resolve } = answers[index];
      act(() => resolve({ id: `id-${file.name}`, filename: file.name }));
    }

    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1));
    expect(
      onUploadComplete.mock.calls[0][0].map((m: { id: string }) => m.id)
    ).toEqual(["id-a.png", "id-b.png", "id-c.png"]);
  });
});
