// @vitest-environment jsdom

/**
 * A visitor's private file on a submission's page: the file the submission
 * holds is drawn as private, with Nextly's download for a person who may
 * use it and the reason for one who may not; a copy to the media library is
 * offered only to a person who may make one, asks first, and goes through
 * the download and then a media upload as the person; and an answer the
 * submission holds no private file for is read from the media library.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AskedSnapshot } from "../../../utils/asked-fields";

import { SubmissionFilesProvider } from "./PrivateFileCard";
import { SubmissionAnswers } from "./SubmissionAnswers";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DOWNLOAD = "/admin/api/files/form-files/f1/download";

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );

const ASKED: AskedSnapshot = {
  fields: [
    { name: "cv", label: "CV", type: "file" },
    { name: "photo", label: "Photo", type: "file" },
  ],
  hidden: [],
} as unknown as AskedSnapshot;

/** The submission's files as the route answers them for this person. */
function file(more: Record<string, unknown> = {}) {
  return {
    id: "f1",
    field: "cv",
    filename: "cv.pdf",
    mimeType: "application/pdf",
    size: 48 * 1024,
    download: DOWNLOAD,
    canCopyToMedia: true,
    ...more,
  };
}

/** The address a `fetch` call asked for, however it was given. */
function urlOf(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input instanceof Request ? input.url : "";
}

/** The page's answers, with `fetch` answering as `route` says. */
function page(route: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    route(urlOf(input), init)
  );
  vi.stubGlobal("fetch", fetch);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SubmissionFilesProvider submissionId="s1">
        <SubmissionAnswers asked={ASKED} data={{ cv: "f1", photo: "m-old" }} />
      </SubmissionFilesProvider>
    </QueryClientProvider>
  );
  return fetch;
}

describe("a visitor's private file", () => {
  it("is drawn as private with its download, and an older answer from the media library", async () => {
    page(url => {
      if (url.endsWith("/submissions/s1/files")) {
        return json(200, { items: [file()], meta: {} });
      }
      if (url === "/admin/api/media/m-old") {
        return json(200, {
          id: "m-old",
          originalFilename: "old.png",
          size: 10,
        });
      }
      return json(404, {});
    });

    expect(await screen.findByText("cv.pdf")).toBeTruthy();
    expect(screen.getByText("Private")).toBeTruthy();
    expect(screen.getByText(/PDF · 48 KB/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Download cv.pdf" }).getAttribute("href")
    ).toBe(DOWNLOAD);
    expect(await screen.findByText("old.png")).toBeTruthy();
  });

  it("tells a person who may not download why, and offers no copy", async () => {
    page(url =>
      url.endsWith("/submissions/s1/files")
        ? json(200, {
            items: [file({ download: null, canCopyToMedia: false })],
            meta: {},
          })
        : json(404, {})
    );

    expect(await screen.findByText("cv.pdf")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Download cv.pdf" })).toBeNull();
    expect(
      screen.getByRole("img", {
        name: "Ask an admin for permission to download files",
      })
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "More for cv.pdf" })
    ).toBeNull();
  });

  it("adds a copy to the media library only once asked, through the download", async () => {
    const fetch = page((url, init) => {
      if (url.endsWith("/submissions/s1/files")) {
        return json(200, { items: [file()], meta: {} });
      }
      if (url === DOWNLOAD) {
        return Promise.resolve(new Response("%PDF-1.4", { status: 200 }));
      }
      if (url === "/admin/api/media" && init?.method === "POST") {
        return json(201, { message: "Uploaded.", item: { id: "m9" } });
      }
      return json(404, {});
    });
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "More for cv.pdf" })
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Add to media library…" })
    );
    expect(
      await screen.findByText("Add a copy to the media library?")
    ).toBeTruthy();
    // Nothing is copied before the person confirms.
    expect(fetch.mock.calls.map(call => urlOf(call[0]))).not.toContain(
      "/admin/api/media"
    );

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Add a copy" }));
    });

    const urls = fetch.mock.calls.map(call => urlOf(call[0]));
    expect(urls.indexOf(DOWNLOAD)).toBeGreaterThan(-1);
    expect(urls.indexOf("/admin/api/media")).toBeGreaterThan(
      urls.indexOf(DOWNLOAD)
    );
    const upload = fetch.mock.calls.find(
      call => urlOf(call[0]) === "/admin/api/media"
    );
    const body = upload?.[1]?.body;
    if (!(body instanceof FormData)) throw new Error("no media upload sent");
    const sent = body.get("file") as File;
    expect(sent.name).toBe("cv.pdf");
    expect(sent.type).toBe("application/pdf");
    // The downloaded bytes, all of them.
    expect(sent.size).toBe("%PDF-1.4".length);
  });
});
