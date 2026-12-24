/**
 * The dropzone refuses a file over the server's upload limit before sending
 * it, and states that limit. The limit is the number the server works out
 * (its `limits.fileSize`, lowered to what the host lets a request carry), read
 * from the workspace payload: never a number written into the admin. A field's
 * own smaller limit wins.
 *
 * The plausible broken dropzone keeps a size of its own (10 MB) and sends a
 * 5 MB file the host then refuses; the separating case is a file between the
 * server's limit and that number.
 */
import { fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";

import type { DroppedFiles } from "../UploadTray/useUploadQueue";

import { useMediaFileDrop } from "./useMediaFileDrop";

const MB = 1024 * 1024;
const workspace = vi.hoisted(() => ({
  uploads: undefined as { maxFileSize?: number } | undefined,
}));

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ uploads: workspace.uploads }),
}));

function fileOf(size: number): File {
  const file = new File(["x"], "photo.png", { type: "image/png" });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function Drop({
  onFiles,
  maxFileSize,
  told,
}: {
  onFiles: (files: DroppedFiles) => void;
  maxFileSize?: number;
  told: (limit: { maxSize: number | undefined; description: string }) => void;
}) {
  const drop = useMediaFileDrop({ onFiles, maxFileSize });
  told({ maxSize: drop.maxSize, description: drop.description });
  return (
    <div {...drop.getRootProps()}>
      <input data-testid="choose" {...drop.getInputProps()} />
    </div>
  );
}

async function choose(size: number, maxFileSize?: number) {
  const onFiles = vi.fn<(files: DroppedFiles) => void>();
  const told = vi.fn();
  const view = render(
    <Drop onFiles={onFiles} maxFileSize={maxFileSize} told={told} />
  );
  fireEvent.change(view.getByTestId("choose"), {
    target: { files: [fileOf(size)] },
  });
  await waitFor(() => expect(onFiles).toHaveBeenCalled());
  return { dropped: onFiles.mock.calls[0]![0], limit: told.mock.lastCall![0] };
}

describe("the dropzone's size limit", () => {
  it("is the server's, and refuses a file over it before sending", async () => {
    workspace.uploads = { maxFileSize: 4 * MB };

    const { dropped, limit } = await choose(5 * MB);

    expect(limit.maxSize).toBe(4 * MB);
    expect(limit.description).toContain("up to 4 MB");
    expect(dropped.accepted).toEqual([]);
    expect(dropped.refused.map(r => r.reason)).toEqual([
      "File is too large (max 4 MB)",
    ]);
  });

  it("takes a file under it", async () => {
    workspace.uploads = { maxFileSize: 4 * MB };

    const { dropped } = await choose(3 * MB);

    expect(dropped.accepted).toHaveLength(1);
    expect(dropped.refused).toEqual([]);
  });

  it("is a field's own limit where that is smaller", async () => {
    workspace.uploads = { maxFileSize: 4 * MB };

    const { dropped, limit } = await choose(3 * MB, 2 * MB);

    expect(limit.maxSize).toBe(2 * MB);
    expect(dropped.refused.map(r => r.reason)).toEqual([
      "File is too large (max 2 MB)",
    ]);
  });

  it("refuses every file where the server leaves no room for one", async () => {
    workspace.uploads = { maxFileSize: 0 };

    const { dropped, limit } = await choose(1);

    expect(limit.maxSize).toBe(0);
    expect(dropped.accepted).toEqual([]);
  });
});
