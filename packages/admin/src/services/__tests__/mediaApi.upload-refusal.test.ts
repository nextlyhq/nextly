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

/**
 * A file too large to upload says so, with the largest size the server works
 * out, whoever refused it: the host before the server ran (in plain text, as
 * Vercel answers a body over its limit), the server's own body limit, or the
 * server's per-file limit. One wording, the dropzone's, for all three.
 */
describe("an upload too large for the server or its host", () => {
  const MB = 1024 * 1024;
  const big = () => new File(["x"], "photo.jpg", { type: "image/jpeg" });

  it("says the file is too large, with the limit, when the host refuses it in plain text", async () => {
    answer = {
      status: 413,
      responseText: "Request Entity Too Large\n\nFUNCTION_PAYLOAD_TOO_LARGE\n",
    };

    const refusal = await uploadMedia(
      big(),
      undefined,
      undefined,
      4 * MB
    ).catch((e: unknown) => e);

    expect(refusal).toMatchObject({
      message: "File is too large (max 4 MB)",
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
  });

  it("says the same when the server refuses the body or the file", async () => {
    for (const body of [
      {
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: "The request is too large.",
        },
      },
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed.",
          data: {
            errors: [
              {
                path: "file",
                code: "SIZE_EXCEEDED",
                message: "This file is too large.",
              },
            ],
          },
        },
      },
    ]) {
      answer = {
        status: body.error.code === "PAYLOAD_TOO_LARGE" ? 413 : 400,
        responseText: JSON.stringify(body),
      };
      await expect(
        uploadMedia(big(), undefined, undefined, 4 * MB)
      ).rejects.toThrow("File is too large (max 4 MB)");
    }
  });

  it("names no number for an SVG the server finds too large: its own cap may be smaller", async () => {
    answer = {
      status: 400,
      responseText: JSON.stringify({
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed.",
          data: {
            errors: [
              {
                path: "file",
                code: "SIZE_EXCEEDED",
                message: "This file is too large.",
              },
            ],
          },
        },
      }),
    };
    const svg = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" });

    await expect(
      uploadMedia(svg, undefined, undefined, 4 * MB)
    ).rejects.toThrow(/^File is too large$/);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(answer.responseText, {
            status: 400,
            headers: { "Content-Type": "application/json" },
          })
      )
    );
    await expect(replaceMediaFile("m1", svg, 4 * MB)).rejects.toThrow(
      /^File is too large$/
    );
  });

  it("says it without a number where the limit isn't known", async () => {
    answer = { status: 413, responseText: "Request Entity Too Large" };

    await expect(uploadMedia(big())).rejects.toThrow(/^File is too large$/);
  });

  it("says the same for a Replace the host refuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("Request Entity Too Large", {
            status: 413,
            headers: { "Content-Type": "text/plain" },
          })
      )
    );

    await expect(replaceMediaFile("m1", big(), 4 * MB)).rejects.toThrow(
      "File is too large (max 4 MB)"
    );
  });
});
