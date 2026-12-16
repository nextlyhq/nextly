/**
 * The outline Media's screen draws while its code loads follows the view the
 * person keeps on this device: the list's rows for someone who chose the
 * list, so they never see a grid before their list, and the grid's tiles
 * otherwise, as Media itself opens.
 *
 * @module components/shared/loading-frame/__tests__/media-outline.test
 */
import { afterEach, describe, expect, it } from "vitest";

import { render } from "@admin/__tests__/utils";
import { MEDIA_FIRST_SCREEN_COUNT } from "@admin/components/features/media-library/MediaCard/MediaPicture";

import { MediaOutline } from "../outlines";

const VIEW_KEY = "nextly:admin:media:view-mode";

const gridOutline = (container: HTMLElement) =>
  container.querySelector('[data-media-outline="grid"]');

afterEach(() => window.localStorage.clear());

describe("Media's loading outline", () => {
  it("draws the grid's tiles for someone who has never chosen a view", () => {
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)?.children).toHaveLength(12);
    expect(
      container.querySelector('[aria-label="Loading media files"]')
    ).toBeNull();
  });

  it("draws the list's own loading rows, and no tile, for someone who chose the list", () => {
    window.localStorage.setItem(VIEW_KEY, "list");
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)).toBeNull();
    // The rows the list itself draws while its first page loads, so the wait
    // keeps one shape when Media takes it over.
    expect(
      container.querySelector('[aria-label="Loading media files"]')
    ).not.toBeNull();
    // Still, as every loading outline is.
    expect(container.querySelector(".animate-pulse")).toBeNull();
  });

  it("draws as many tiles as Media's first screen holds", () => {
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)?.children).toHaveLength(
      MEDIA_FIRST_SCREEN_COUNT
    );
  });

  it("draws the grid's tiles for someone who chose the grid", () => {
    window.localStorage.setItem(VIEW_KEY, "grid");
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)?.children).toHaveLength(12);
  });
});
