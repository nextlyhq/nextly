/**
 * A file the server refuses shows the server's reason in the upload tray, not
 * the bare "Validation failed." of the validation shape.
 *
 * Rendered with the real upload client and hook, and only the network faked,
 * because the fault lay between them: the server sent the reason in the
 * response's issues and the tray showed the error's top-level message.
 */
import { screen, within } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";

import { UploadTray } from "../UploadTray";
import { useUploadQueue } from "../UploadTray/useUploadQueue";

const SVG_REFUSED = JSON.stringify({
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
});

/** Enough of `XMLHttpRequest` for the upload: every send is refused. */
class RefusingXhr {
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
    this.status = 400;
    this.responseText = SVG_REFUSED;
    queueMicrotask(() => this.onLoad?.());
  }
}

beforeEach(() => {
  vi.stubGlobal("XMLHttpRequest", RefusingXhr);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The tray over a queue that is handed `file` once, as a drop would. */
function TrayWith({ file }: { file: File }): React.JSX.Element {
  const queue = useUploadQueue();
  const { add } = queue;
  React.useEffect(() => {
    add({ accepted: [file], refused: [] }, null);
  }, [add, file]);
  return <UploadTray queue={queue} placement="inline" />;
}

describe("the upload tray when the server refuses a file", () => {
  it("shows the server's reason for the file", async () => {
    const file = new File(["<svg></svg>"], "stripe.svg", {
      type: "image/svg+xml",
    });
    renderWithProviders(<TrayWith file={file} />);

    const reason = await screen.findByText(
      "This SVG file could not be processed."
    );
    const row = reason.closest("li");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText("stripe.svg")).toBeVisible();
    expect(screen.queryByText("Validation failed.")).toBeNull();
  });
});
