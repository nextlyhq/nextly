/**
 * The upload field's preview draws the image's thumbnail whole, fitted inside
 * its square on a neutral backdrop, as the media library's tiles and the
 * picker do. A fitted thumbnail and an older square one both show whole; a
 * fill would crop a wide or tall picture's edges away.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { UploadPreview } from "./UploadPreview";

describe("the upload field's preview", () => {
  it("draws the thumbnail whole, fitted inside the square on a neutral backdrop", () => {
    render(
      <UploadPreview
        file={{
          id: "m1",
          filename: "coast.jpg",
          url: "/uploads/coast.jpg",
          thumbnailUrl: "/uploads/thumb_coast.jpg",
          mimeType: "image/jpeg",
        }}
        onRemove={vi.fn()}
      />
    );
    const image = screen.getByRole("img", { name: "coast.jpg" });

    expect(image).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/thumb_coast.jpg"
    );
    expect(image).toHaveClass("object-contain", "h-full", "w-full");
    expect(image).not.toHaveClass("object-cover");
    expect(image.parentElement).toHaveClass("bg-muted");
  });

  it("draws the admin's 320 px thumbnail, as a library tile does, when the item has one", () => {
    render(
      <UploadPreview
        file={{
          id: "m1",
          filename: "coast.jpg",
          url: "/uploads/coast.jpg",
          thumbnailUrl: "/uploads/thumb_coast.jpg",
          thumbnail320Url: "/uploads/coast-320.webp",
          mimeType: "image/jpeg",
        }}
        onRemove={vi.fn()}
      />
    );

    expect(screen.getByRole("img", { name: "coast.jpg" })).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/coast-320.webp"
    );
  });

  it("draws the original of an image with no thumbnail at all", () => {
    render(
      <UploadPreview
        file={{
          id: "m1",
          filename: "coast.jpg",
          url: "/uploads/coast.jpg",
          mimeType: "image/jpeg",
        }}
        onRemove={vi.fn()}
      />
    );

    expect(screen.getByRole("img", { name: "coast.jpg" })).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/coast.jpg"
    );
  });

  it("draws an SVG as a library tile does: its 320 px thumbnail when made", () => {
    render(
      <UploadPreview
        file={{
          id: "m1",
          filename: "logo.svg",
          url: "/uploads/logo.svg",
          thumbnail320Url: "/uploads/logo-320.webp",
          mimeType: "image/svg+xml",
        }}
        onRemove={vi.fn()}
      />
    );

    expect(screen.getByRole("img", { name: "logo.svg" })).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/logo-320.webp"
    );
  });

  it("draws an SVG with no thumbnail from its original", () => {
    render(
      <UploadPreview
        file={{
          id: "m1",
          filename: "logo.svg",
          url: "/uploads/logo.svg",
          mimeType: "image/svg+xml",
        }}
        onRemove={vi.fn()}
      />
    );

    expect(screen.getByRole("img", { name: "logo.svg" })).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/logo.svg"
    );
  });

  it("falls back to the original through the admin's own media route, once", () => {
    render(
      <UploadPreview
        file={{
          id: "m1",
          filename: "coast.jpg",
          url: "/uploads/coast.jpg",
          thumbnailUrl: "/uploads/thumb_coast.jpg",
          mimeType: "image/jpeg",
        }}
        onRemove={vi.fn()}
      />
    );
    const image = screen.getByRole("img", { name: "coast.jpg" });

    fireEvent.error(image);
    expect(image).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/coast.jpg"
    );
    // The original failing too is left as it is, rather than retried.
    fireEvent.error(image);
    expect(image).toHaveAttribute(
      "src",
      "/admin/api/media/file/uploads/coast.jpg"
    );
  });
});
