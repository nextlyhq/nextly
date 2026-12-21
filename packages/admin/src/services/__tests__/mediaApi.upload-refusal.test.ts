/**
 * What an upload's error says when the server refuses the file.
 *
 * The server answers a refused file with its validation shape: the top-level
 * message is "Validation failed." and the reason is the file's issue in
 * `data.errors`. Every place that shows an upload's failure (the upload tray,
 * the picker, the page builder's image controls, a plugin using the shared
 * upload hook) reads the error's `message`, so the reason has to be there:
 * "Validation failed." alone tells someone their file was refused and not why.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { replaceMediaFile } from "../../components/features/media-library/media-library-api";
import { uploadMedia } from "../mediaApi";

const SVG_REFUSED = {
  error: {
    code: "VALIDATION_ERROR",
    message: "Validation failed.",
    data: {
      errors: [
        {
          path: "file",
          code: "SVG_SANITIZATION_FAILED",
          message: "This SVG file could not be processed.",
        },
      ],
    },
    requestId: "req-1",
  },
};

/** The answer the fake server gives to the upload's `send`. */
let answer: { status: number; responseText: string };

/** Enough of `XMLHttpRequest` for `uploadMediaOnce`: it answers on `send`. */
class FakeXhr {
  status = 0;
  responseText = "";
  withCredentials = false;
  upload = { addEventListener: () => undefined };
  private onLoad: (() => void) | undefined;

  addEventListener(type: string, listener: () => void): void {
    if (type === "load") this.onLoad = listener;
  }

  open(): void {}

  send(): void {
    this.status = answer.status;
    this.responseText = answer.responseText;
    queueMicrotask(() => this.onLoad?.());
  }
}

beforeEach(() => {
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const svg = () =>
  new File(["<svg></svg>"], "stripe.svg", { type: "image/svg+xml" });

describe("an upload the server refuses", () => {
  it("says the file's reason, keeping the code, status and issues", async () => {
    answer = { status: 400, responseText: JSON.stringify(SVG_REFUSED) };

    const refusal = await uploadMedia(svg()).catch((e: unknown) => e);

    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).toMatchObject({
      message: "This SVG file could not be processed.",
      status: 400,
      code: "VALIDATION_ERROR",
      requestId: "req-1",
      data: SVG_REFUSED.error.data,
    });
  });

  it("says each reason when the server gives several", async () => {
    const two = structuredClone(SVG_REFUSED);
    two.error.data.errors = [
      {
        path: "file",
        code: "MIME_NOT_ALLOWED",
        message: "This file type is not allowed.",
      },
      { path: "size", code: "INVALID", message: "File size is invalid." },
    ];
    answer = { status: 400, responseText: JSON.stringify(two) };

    await expect(uploadMedia(svg())).rejects.toThrow(
      "This file type is not allowed. File size is invalid."
    );
  });

  it("keeps the server's message when the refusal names no reason", async () => {
    answer = {
      status: 403,
      responseText: JSON.stringify({
        error: { code: "FORBIDDEN", message: "You can't upload files." },
      }),
    };

    await expect(uploadMedia(svg())).rejects.toThrow("You can't upload files.");
  });
});

describe("a Replace the server refuses", () => {
  it("says the file's reason", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(SVG_REFUSED), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const refusal = await replaceMediaFile("m1", svg()).catch(
      (e: unknown) => e
    );

    expect(fetchMock).toHaveBeenCalled();
    expect(refusal).toMatchObject({
      message: "This SVG file could not be processed.",
      status: 400,
      code: "VALIDATION_ERROR",
    });
  });
});
