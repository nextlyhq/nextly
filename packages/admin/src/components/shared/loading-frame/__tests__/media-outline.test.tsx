/**
 * The outline Media's screen draws while its code loads follows the view the
 * server last answered on this device for the person: the list's rows for
 * someone who chose the list, the grid's tiles for someone who chose the grid,
 * and neither where the device kept no view (a new browser, or after signing
 * out), so nobody sees a grid before their list.
 *
 * @module components/shared/loading-frame/__tests__/media-outline.test
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { render } from "@admin/__tests__/utils";
import { MEDIA_FIRST_SCREEN_COUNT } from "@admin/components/features/media-library/MediaCard/MediaPicture";
import {
  DEFAULT_PREFERENCES,
  keepAnswer,
} from "@admin/hooks/queries/useMyPreferences";
import {
  confirmLabels,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

import { MediaOutline } from "../outlines";

/** Keep `view` on this device as the server's last answer for the person. */
function keptView(view: "grid" | "list"): void {
  keepAnswer({ ...DEFAULT_PREFERENCES, mediaView: view });
}

beforeEach(() => {
  resetDeviceMemoryForTests();
  confirmLabels({
    user: "user-a",
    schemaVersion: "1",
    permissionVersion: "p1",
  });
});

const gridOutline = (container: HTMLElement) =>
  container.querySelector('[data-media-outline="grid"]');

afterEach(() => window.localStorage.clear());

describe("Media's loading outline", () => {
  it("draws neither view where the device kept none for the person", () => {
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)).toBeNull();
    expect(
      container.querySelector('[aria-label="Loading media files"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-media-outline="neutral"]')
    ).not.toBeNull();
  });

  it("draws the list's own loading rows, and no tile, for someone who chose the list", () => {
    keptView("list");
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
    keptView("grid");
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)?.children).toHaveLength(
      MEDIA_FIRST_SCREEN_COUNT
    );
  });

  it("draws the grid's tiles for someone who chose the grid", () => {
    keptView("grid");
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)?.children).toHaveLength(12);
  });

  it("draws neither view where only the device, not the server, kept the list", () => {
    window.localStorage.setItem("nextly:admin:media:view-mode", "list");
    const { container } = render(<MediaOutline />);
    expect(gridOutline(container)).toBeNull();
    expect(
      container.querySelector('[aria-label="Loading media files"]')
    ).toBeNull();
  });
});
