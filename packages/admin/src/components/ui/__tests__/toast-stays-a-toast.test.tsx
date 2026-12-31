/**
 * A toast stays a toast: showing one, of any kind, sends nothing anywhere, so
 * no toast is ever stored or becomes an Inbox item. A toast answers the
 * person's own click, and the Inbox is for what others did or what needs
 * fixing.
 *
 * Every request the admin makes goes through `fetch` (or, for a few older
 * paths, `XMLHttpRequest`), so both are watched while each kind of toast is
 * shown and dismissed. The watch is shown to see the Inbox's own write first:
 * marking an item read goes through the same `fetch` and is caught, so a
 * silent watch below means no request, not a blind instrument.
 */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { noticesApi } from "@admin/components/features/notifications/notices-api";

import { Toaster, toast } from "../toaster";

let fetchSpy: ReturnType<typeof vi.spyOn>;
let xhrOpen: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ marked: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  );
  xhrOpen = vi.spyOn(XMLHttpRequest.prototype, "open");
});

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  vi.restoreAllMocks();
});

/**
 * The paths of every request made so far, by either door. The spies are typed
 * for any method, so each call's arguments are read as unknown and narrowed.
 */
function requests(): string[] {
  return [
    ...fetchSpy.mock.calls.map(([input]: unknown[]) =>
      input instanceof Request ? input.url : String(input)
    ),
    ...xhrOpen.mock.calls.map(([, url]: unknown[]) => String(url)),
  ];
}

describe("a toast", () => {
  it("is watched: the Inbox's own write is seen", async () => {
    await noticesApi.markRead({ ids: ["n1"] }).catch(() => undefined);

    expect(requests().some(url => url.includes("/notices/read"))).toBe(true);
  });

  it("of every kind, sends nothing while shown and dismissed", async () => {
    const { container } = render(<Toaster />);

    act(() => {
      toast("Saved");
      toast.success("Published");
      toast.error("Could not save");
      toast.warning("Unsaved changes");
      toast.info("Draft kept");
      toast.message("Copied", {
        description: "The link is on your clipboard.",
      });
      const id = toast.loading("Saving");
      toast.dismiss(id);
    });
    await act(async () => {
      toast.promise(Promise.resolve("done"), {
        loading: "Saving",
        success: "Saved",
        error: "Failed",
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll("[data-sonner-toast]").length
      ).toBeGreaterThan(0);
    });
    act(() => {
      toast.dismiss();
    });

    expect(requests()).toEqual([]);
  });
});
