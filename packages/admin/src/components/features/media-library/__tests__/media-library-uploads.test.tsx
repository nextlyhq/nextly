/**
 * Uploads in the media library: files dropped anywhere on the page, or chosen
 * with Upload, go into the folder on screen through one queue, and the tray
 * lists each with its progress.
 *
 * These render the whole page with the network stubbed and every upload
 * HELD, answered one at a time by the test, because the properties are about
 * timing: no more than three requests are open at once, a fourth starts only
 * when one of those finishes, and a failure or a refusal leaves the rest
 * moving. A queue that sent everything at once, or one at a time, would show
 * the same eight rows; only the count of open requests tells them apart.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { filesDrag, filesPaste } from "@admin/__tests__/helpers/file-drag";
import { renderWithProviders } from "@admin/__tests__/utils";
import { TOAST_OFFSET_BOTTOM_PROPERTY } from "@admin/constants/ui";

const MB = 1024 * 1024;

/** An upload the test answers: its file, folder and progress callback. */
interface HeldUpload {
  file: File;
  folderId: string | null | undefined;
  onProgress?: (progress: number) => void;
  resolve: (media: unknown) => void;
  reject: (error: Error) => void;
}

const api = vi.hoisted(() => ({
  fetchMedia: vi.fn(),
  uploadMedia: vi.fn(),
  listRootFolders: vi.fn(),
  getFolderContents: vi.fn(),
  getFolderById: vi.fn(),
  updateMedia: vi.fn(),
}));
vi.mock("@admin/services/mediaApi", () => ({
  fetchMedia: (...a: unknown[]) => api.fetchMedia(...a),
  listRootFolders: (...a: unknown[]) => api.listRootFolders(...a),
  listSubfolders: vi.fn(() => Promise.resolve([])),
  getFolderContents: (...a: unknown[]) => api.getFolderContents(...a),
  updateMedia: (...a: unknown[]) => api.updateMedia(...a),
  bulkDeleteMedia: vi.fn(),
  deleteMedia: vi.fn(),
  getMediaById: vi.fn(),
  uploadMedia: (...a: unknown[]) => api.uploadMedia(...a),
  createFolder: vi.fn(),
  getFolderById: (...a: unknown[]) => api.getFolderById(...a),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
  moveMediaToFolder: vi.fn(),
}));

// The permissions the page is rendered with, by slug.
const held = vi.hoisted(() => ({ slugs: new Set<string>() }));
// The largest file the server says an upload can send, as the workspace answer states it.
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ uploads: { maxFileSize: 10 * 1024 * 1024 } }),
}));

vi.mock("@admin/hooks/useCan", () => ({
  useCan: (slug: string) => held.slugs.has(slug),
}));

import { MediaProvider } from "@admin/context/providers/MediaProvider";

import { MediaLibrary } from "..";

const EDITOR = ["read-media", "create-media", "update-media", "delete-media"];
const READER = ["read-media"];

const BRAND = {
  id: "f1",
  name: "Brand",
  parentId: null,
  createdBy: "u1",
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

let uploads: HeldUpload[] = [];
// The most requests that were open at the same moment.
let open = 0;
let mostOpen = 0;

function holdUploads(): void {
  uploads = [];
  open = 0;
  mostOpen = 0;
  api.uploadMedia.mockImplementation(
    (
      file: File,
      onProgress?: (progress: number) => void,
      folderId?: string | null
    ) =>
      new Promise((resolve, reject) => {
        open += 1;
        mostOpen = Math.max(mostOpen, open);
        const settle =
          <T,>(fn: (value: T) => void) =>
          (value: T) => {
            open -= 1;
            fn(value);
          };
        uploads.push({
          file,
          folderId,
          onProgress,
          resolve: settle(resolve),
          reject: settle(reject),
        });
      })
  );
}

function png(name: string, size = 1000): File {
  const file = new File(["x"], name, { type: "image/png" });
  // The size is what the limit reads; the content doesn't matter here.
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function media(file: File) {
  return {
    id: `id-${file.name}`,
    filename: file.name,
    originalFilename: file.name,
    mimeType: file.type,
    size: file.size,
    url: `/uploads/${file.name}`,
    folderId: null,
    uploadedAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    uploadedBy: "u1",
  };
}

function renderLibrary() {
  api.fetchMedia.mockResolvedValue({
    data: [],
    meta: { total: 0, page: 1, limit: 24, totalPages: 0 },
  });
  return renderWithProviders(
    <MediaProvider>
      <MediaLibrary />
    </MediaProvider>
  );
}

/** Drops `files` on `target`, which is somewhere on the library's page. */
async function dropOn(target: HTMLElement, files: File[]): Promise<void> {
  // React Dropzone reads a drag's files asynchronously, so the drop waits for
  // the overlay, as a person's drop always comes after it is drawn.
  fireEvent.dragEnter(target, filesDrag(files));
  await screen.findByText(/^Drop to upload to/);
  fireEvent.drop(target, filesDrag(files));
  await waitFor(() => expect(screen.getByLabelText("Uploads")).toBeVisible());
}

const tray = () => screen.getByRole("region", { name: "Uploads" });
const row = (name: string) =>
  within(tray())
    .getAllByRole("listitem")
    .find(item => within(item).queryByText(name) !== null) as HTMLElement;
const liveRegion = () =>
  screen
    .getAllByRole("status")
    .find(element => element.getAttribute("aria-live") === "polite")!;

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.clearAllMocks();
  held.slugs = new Set(EDITOR);
  api.listRootFolders.mockResolvedValue([]);
  holdUploads();
});

describe("the drop overlay", () => {
  it("covers the page while files are dragged over it, saying where they go and what it takes", async () => {
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    expect(screen.queryByText(/^Drop to upload to/)).toBeNull();

    fireEvent.dragEnter(heading, filesDrag([png("a.png")]));
    expect(
      await screen.findByText("Drop to upload to Media Library")
    ).toBeVisible();
    // The size the server takes is stated before anything is sent.
    expect(screen.getByText(/up to 10 MB$/)).toBeVisible();

    fireEvent.dragLeave(heading, filesDrag([png("a.png")]));
    await waitFor(() =>
      expect(screen.queryByText(/^Drop to upload to/)).toBeNull()
    );
  });

  it("uploads what is dropped into the folder on screen", async () => {
    api.listRootFolders.mockResolvedValue([BRAND]);
    api.getFolderContents.mockResolvedValue({
      folder: BRAND,
      subfolders: [],
      files: [],
      breadcrumbs: [{ id: "f1", name: "Brand" }],
    });
    api.getFolderById.mockResolvedValue(BRAND);
    renderLibrary();
    await userEvent.click(
      await screen.findByRole("button", { name: /^Brand/ })
    );
    await waitFor(() =>
      expect(api.fetchMedia).toHaveBeenLastCalledWith(
        expect.objectContaining({ folderId: "f1" })
      )
    );

    const heading = screen.getByRole("heading", { name: "Media Library" });
    fireEvent.dragEnter(heading, filesDrag([png("logo.png")]));
    expect(await screen.findByText("Drop to upload to Brand")).toBeVisible();

    await dropOn(heading, [png("logo.png")]);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0].file.name).toBe("logo.png");
    expect(uploads[0].folderId).toBe("f1");
    // The overlay is gone once the files have landed.
    expect(screen.queryByText(/^Drop to upload to/)).toBeNull();
  });

  it("ignores a drag that carries no files, such as one from inside the page", async () => {
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });

    // Text or a link dragged across the page: no files in it.
    fireEvent.dragEnter(heading, {
      dataTransfer: { files: [], types: ["text/plain", "text/uri-list"] },
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(screen.queryByText(/^Drop to upload to/)).toBeNull();
    // An image dragged off this page, which a browser may offer as a file:
    // the drag started here, so it is not an upload.
    fireEvent.dragStart(heading);
    fireEvent.dragEnter(heading, filesDrag([png("tile.png")]));
    // Its drop is still cancelled: left to the browser, a dropped image or
    // link can open in place of the admin. `fireEvent` answers false for an
    // event a handler called preventDefault() on.
    expect(fireEvent.dragOver(heading, filesDrag([png("tile.png")]))).toBe(
      false
    );
    expect(fireEvent.drop(heading, filesDrag([png("tile.png")]))).toBe(false);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(screen.queryByText(/^Drop to upload to/)).toBeNull();
    expect(uploads).toHaveLength(0);

    // POSITIVE CONTROL: the same files from outside the page are taken once
    // the page's own drag has ended.
    fireEvent.dragEnd(heading);
    fireEvent.dragEnter(heading, filesDrag([png("outside.png")]));
    expect(
      await screen.findByText("Drop to upload to Media Library")
    ).toBeVisible();
    fireEvent.drop(heading, filesDrag([png("outside.png")]));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0].file.name).toBe("outside.png");
  });

  it("puts a caller's className on its outermost element", async () => {
    // MediaLibrary is published, and a page lays it out by the class it
    // passes (flex-1, h-full, a grid span): that class has to be on the
    // element the page's layout places, not on one inside it.
    api.fetchMedia.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 24, totalPages: 0 },
    });
    renderWithProviders(
      <div data-testid="host">
        <MediaProvider>
          <MediaLibrary className="caller-layout" />
        </MediaProvider>
      </div>
    );
    await screen.findByRole("heading", { name: "Media Library" });

    const root = screen.getByTestId("host").firstElementChild;
    expect(root).toHaveClass("caller-layout");
    // The same element takes the drop: the overlay is drawn inside it.
    fireEvent.dragEnter(root!, filesDrag([png("a.png")]));
    expect(
      await screen.findByText("Drop to upload to Media Library")
    ).toBeVisible();
    expect(root).toContainElement(
      screen.getByText("Drop to upload to Media Library")
    );
  });

  it("gives a reader no drop target and no Upload", async () => {
    held.slugs = new Set(READER);
    const { container } = renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });

    fireEvent.dragEnter(heading, filesDrag([png("a.png")]));
    // The drop is still cancelled: left to the browser, the file would open
    // in place of the admin. `fireEvent` answers false for an event a
    // handler called preventDefault() on.
    expect(fireEvent.drop(heading, filesDrag([png("a.png")]))).toBe(false);
    // Give a drop the turn React Dropzone needs to read its files.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(screen.queryByText(/^Drop to upload to/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
    expect(api.uploadMedia).not.toHaveBeenCalled();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /Upload/ })).toBeNull();
  });
});

describe("what a drop takes", () => {
  /*
   * These go through React Dropzone's own matching rather than reading the
   * accept map, because the map's meaning is the library's: the same entries
   * took different files before and after it began reading a wildcard paired
   * with suffixes as those suffixes alone.
   */
  it("takes a file the browser gives no type by its name, and only a name the server accepts", async () => {
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    // A browser reports no type for a format its platform does not register,
    // web fonts on many, and React Dropzone guesses one only for a short list
    // of common suffixes that holds neither of these. The name is all there
    // is to match.
    const woff2 = new File(["x"], "brand.woff2", { type: "" });
    const woff = new File(["x"], "brand.woff", { type: "" });
    // The control: a typeless file whose name the server does not accept, so
    // a drop taking every typeless file cannot pass.
    const archive = new File(["x"], "notes.rar", { type: "" });

    await dropOn(heading, [woff2, woff, archive]);

    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads.map(upload => upload.file.name)).toEqual([
      "brand.woff2",
      "brand.woff",
    ]);
    expect(
      within(row("notes.rar")).getByText("File type is not supported")
    ).toBeVisible();
  });

  it("takes any type in a family it offers, not only the formats this build lists", async () => {
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    // An install can widen the server's list (`additionalMimeTypes`), and
    // the admin is not told, so an image this build does not list goes to
    // the server, which is the authority on it.
    const heic = new File(["x"], "photo.heic", { type: "image/heic" });
    // The control: outside every family the drop offers.
    const program = new File(["x"], "setup.exe", {
      type: "application/x-msdownload",
    });

    await dropOn(heading, [heic, program]);

    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0].file.name).toBe("photo.heic");
    expect(
      within(row("setup.exe")).getByText("File type is not supported")
    ).toBeVisible();
  });

  it("leaves a paste carrying files to the field it lands in", async () => {
    renderLibrary();
    const search = await screen.findByRole("searchbox", {
      name: "Search files",
    });
    const copied = png("copied.png");

    // A copied image or file pasted into the search box is not an upload,
    // and the box keeps its own paste: nothing cancels it.
    expect(fireEvent.paste(search, filesPaste([copied]))).toBe(true);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
    expect(uploads).toHaveLength(0);

    // POSITIVE CONTROL: the same file dropped on the same field is taken.
    await dropOn(search, [copied]);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0].file.name).toBe("copied.png");
  });
});

describe("the upload tray", () => {
  it("lists eight files, uploads three at a time and queues the rest", async () => {
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    const files = Array.from({ length: 8 }, (_, i) =>
      png(`photo-${i + 1}.png`)
    );

    await dropOn(heading, files);

    // Every file has a row at once; three are sent and five wait.
    expect(within(tray()).getAllByRole("listitem")).toHaveLength(8);
    await waitFor(() => expect(uploads).toHaveLength(3));
    expect(within(tray()).getAllByText("Waiting")).toHaveLength(5);
    expect(
      within(tray()).getByRole("heading", { name: "Uploading 0 of 8" })
    ).toBeVisible();
    expect(liveRegion()).toHaveTextContent("Uploading 0 of 8");

    // A file's progress shows on its own row.
    act(() => uploads[0].onProgress?.(40));
    expect(within(row("photo-1.png")).getByText("40%")).toBeVisible();
    expect(
      within(row("photo-1.png")).getByRole("progressbar", {
        name: "Uploading photo-1.png: 40%",
      })
    ).toBeVisible();

    // One finishing opens one slot, and the next waiting file takes it.
    act(() => uploads[0].resolve(media(uploads[0].file)));
    await waitFor(() => expect(uploads).toHaveLength(4));
    expect(uploads[3].file.name).toBe("photo-4.png");
    expect(within(row("photo-1.png")).getByText("Done")).toBeVisible();

    // Answer the rest as they are sent.
    for (let answered = 1; answered < 8; answered += 1) {
      await waitFor(() => expect(uploads.length).toBeGreaterThan(answered));
      const upload = uploads[answered];
      act(() => upload.resolve(media(upload.file)));
    }

    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent("Upload finished. 8 uploaded.")
    );
    expect(uploads).toHaveLength(8);
    expect(mostOpen).toBe(3);
    expect(
      within(tray()).getByRole("heading", { name: "8 uploaded" })
    ).toBeVisible();
  });

  it("shows a failure's reason with Retry and a refusal's reason without, and keeps the rest moving", async () => {
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    const tooLarge = png("poster.png", 11 * MB);
    const notAllowed = new File(["x"], "setup.exe", {
      type: "application/x-msdownload",
    });
    const files = [
      png("photo-1.png"),
      png("photo-2.png"),
      tooLarge,
      png("photo-3.png"),
      notAllowed,
      png("photo-4.png"),
      png("photo-5.png"),
      png("photo-6.png"),
    ];

    await dropOn(heading, files);

    // The refused files are never sent, and say why at once.
    expect(
      within(row("poster.png")).getByText("File is too large (max 10 MB)")
    ).toBeVisible();
    expect(
      within(row("setup.exe")).getByText("File type is not supported")
    ).toBeVisible();
    expect(
      within(row("poster.png")).queryByRole("button", { name: /Retry/ })
    ).toBeNull();

    // The first one sent fails at the server; the others carry on.
    await waitFor(() => expect(uploads).toHaveLength(3));
    act(() => uploads[0].reject(new Error("Storage is full.")));
    for (let answered = 1; answered < 6; answered += 1) {
      await waitFor(() => expect(uploads.length).toBeGreaterThan(answered));
      const upload = uploads[answered];
      act(() => upload.resolve(media(upload.file)));
    }

    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent(
        "Upload finished. 5 uploaded, 1 failed, 2 refused."
      )
    );
    const failed = row("photo-1.png");
    expect(within(failed).getByText("Storage is full.")).toBeVisible();
    // Retry narrows the name, which may then be cut short; the whole name
    // stays readable on hover.
    expect(within(failed).getByText("photo-1.png")).toHaveAttribute(
      "title",
      "photo-1.png"
    );
    expect(uploads.map(upload => upload.file.name)).not.toContain("poster.png");
    expect(uploads.map(upload => upload.file.name)).not.toContain("setup.exe");

    // Retry sends the same file again, on its own.
    await userEvent.click(
      within(failed).getByRole("button", { name: "Retry photo-1.png" })
    );
    await waitFor(() => expect(uploads).toHaveLength(7));
    expect(uploads[6].file).toBe(files[0]);
    act(() => uploads[6].resolve(media(uploads[6].file)));
    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent(
        "Upload finished. 6 uploaded, 2 refused."
      )
    );
    expect(within(row("photo-1.png")).getByText("Done")).toBeVisible();
  });

  it("stays until it is closed, by a Close the keyboard reaches, and lifts the toasts above it meanwhile", async () => {
    // A clock the test moves, installed before any timer a closing tray
    // could set; it still runs on its own, so the page's waits keep working.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    const toastOffset = () =>
      document.documentElement.style.getPropertyValue(
        TOAST_OFFSET_BOTTOM_PROPERTY
      );
    expect(toastOffset()).toBe("");

    await dropOn(heading, [png("a.png"), png("b.png")]);
    // While the tray is open the toaster's bottom edge clears it.
    expect(toastOffset()).toMatch(/^calc\(\d+(\.\d+)?px \+ 1\.5rem\)$/);
    await waitFor(() => expect(uploads).toHaveLength(2));
    for (const upload of uploads) {
      act(() => upload.resolve(media(upload.file)));
    }
    await waitFor(() =>
      expect(liveRegion()).toHaveTextContent("Upload finished. 2 uploaded.")
    );

    // Well past any moment a tray might close itself, it is still there,
    // saying how it went.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(
      within(tray()).getByRole("heading", { name: "2 uploaded" })
    ).toBeVisible();

    // Close is the last stop in the page's tab order before the rows' own
    // actions, here each uploaded image's Add alt text: Shift+Tab from the
    // start of the document passes those and lands on it, and it carries the
    // focus ring.
    const close = within(tray()).getByRole("button", { name: "Close uploads" });
    expect(close.className).toMatch(/focus-visible:outline-2/);
    const user = userEvent.setup({
      advanceTimers: vi.advanceTimersByTime,
    });
    (document.activeElement as HTMLElement | null)?.blur();
    await user.tab({ shift: true });
    expect(
      within(row("b.png")).getByRole("button", { name: /alt text/ })
    ).toHaveFocus();
    await user.tab({ shift: true });
    expect(
      within(row("a.png")).getByRole("button", { name: /alt text/ })
    ).toHaveFocus();
    await user.tab({ shift: true });
    expect(close).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
    // Focus goes to the page's heading rather than being dropped, and the
    // toasts go back to their corner.
    expect(heading).toHaveFocus();
    expect(toastOffset()).toBe("");
  });

  it("lets the keyboard reach a list taller than the tray, and only then", async () => {
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    const list = () => within(tray()).getByRole("list");

    // CONTROL: a list that fits is no tab stop, so Close stays the tray's
    // last one.
    await dropOn(heading, [png("a.png")]);
    expect(list()).not.toHaveAttribute("tabindex");

    // The same list once it outgrows the tray. jsdom lays nothing out, so the
    // list's heights are stated: taller inside than the box it scrolls in.
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.tagName === "UL" ? 900 : 0;
      });
    try {
      await dropOn(
        heading,
        Array.from({ length: 8 }, (_, i) => png(`photo-${i + 1}.png`))
      );
      await waitFor(() => expect(list()).toHaveAttribute("tabindex", "0"));
      expect(list()).toHaveAccessibleName("Uploaded files");
      expect(list().className).toMatch(/focus-visible:ring/);
    } finally {
      scrollHeight.mockRestore();
    }
  });

  it("takes files chosen with Upload the same way", async () => {
    const { container } = renderLibrary();
    // The chooser is the browser's own; what the page can show is that Upload
    // asked the file input to open it.
    const openChooser = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => undefined);
    await userEvent.click(
      await screen.findByRole("button", { name: "Upload files" })
    );
    expect(openChooser).toHaveBeenCalledTimes(1);
    openChooser.mockRestore();
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')!;
    // The input is only the chooser's mechanism: Upload is what a person and
    // a screen reader meet, so the input is hidden from both.
    expect(input).toHaveAttribute("aria-hidden", "true");
    expect(input).toHaveAttribute("tabindex", "-1");
    fireEvent.change(input, { target: { files: [png("chosen.png")] } });

    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0].file.name).toBe("chosen.png");
    expect(uploads[0].folderId).toBeNull();
    expect(within(tray()).getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("alt text from the upload tray", () => {
  /*
   * Files upload the moment they are dropped, so there is no form to write
   * alt text in beforehand. The tray is where a person sees the image arrive,
   * so an uploaded image's row offers the same Edit dialog with its alt text
   * field ready to type in.
   */
  it("opens Edit on an uploaded image's alt text, and offers nothing for a file that is not an image", async () => {
    api.updateMedia.mockResolvedValue(undefined);
    renderLibrary();
    const heading = await screen.findByRole("heading", {
      name: "Media Library",
    });
    const brief = new File(["x"], "brief.pdf", { type: "application/pdf" });

    await dropOn(heading, [png("photo-1.png"), brief]);
    await waitFor(() => expect(uploads).toHaveLength(2));
    act(() => uploads.forEach(upload => upload.resolve(media(upload.file))));
    await waitFor(() =>
      expect(within(row("brief.pdf")).getByText("Done")).toBeVisible()
    );

    expect(
      within(row("brief.pdf")).queryByRole("button", { name: /alt text/i })
    ).toBeNull();
    fireEvent.click(
      within(row("photo-1.png")).getByRole("button", {
        name: "Add alt text to photo-1.png",
      })
    );

    // The dialog's code is fetched the first time Add alt text is used, which
    // can outlast the default wait on a busy machine.
    const dialog = await screen.findByRole(
      "dialog",
      { name: "Edit media" },
      { timeout: 15_000 }
    );
    const altText = within(dialog).getByLabelText(/Alt text/);
    await waitFor(() => expect(altText).toHaveFocus());

    fireEvent.change(altText, { target: { value: "A red bicycle" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    );

    await waitFor(() =>
      expect(api.updateMedia).toHaveBeenCalledWith(
        "id-photo-1.png",
        expect.objectContaining({ altText: "A red bicycle" })
      )
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The row keeps the media as it uploaded; opening it again shows what was
    // saved, not the empty field it started with.
    fireEvent.click(
      within(row("photo-1.png")).getByRole("button", {
        name: "Add alt text to photo-1.png",
      })
    );
    const reopened = await screen.findByRole("dialog", { name: "Edit media" });
    expect(within(reopened).getByLabelText(/Alt text/)).toHaveValue(
      "A red bicycle"
    );
  });
});
