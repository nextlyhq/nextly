/**
 * The router is one for the whole admin, however many components ask where
 * the browser is: history is patched once, a move is resolved once and
 * re-renders each caller once, and a `replaceState` that leaves the address as
 * it was (as Radix, Sonner and style libraries make) re-renders none.
 */
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useRouter } from "../useRouter";

vi.mock("../useHydration", () => ({ useHydration: () => true }));
vi.mock("@admin/lib/routing", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/routing")>()),
  startRouteCode: vi.fn(),
}));

const { pushState, replaceState } = History.prototype;

const renders: Record<string, number> = {};
function Caller({ id }: { id: string }) {
  useRouter();
  renders[id] = (renders[id] ?? 0) + 1;
  return null;
}

const CALLERS = ["rail", "panel", "bar", "frame", "account", "palette"];
function Admin() {
  return (
    <>
      {CALLERS.map(id => (
        <Caller key={id} id={id} />
      ))}
    </>
  );
}

/** Let the patch's deferred location change arrive. */
const settle = () => act(() => Promise.resolve());

afterEach(() => {
  window.history.pushState = pushState;
  window.history.replaceState = replaceState;
  window.history.replaceState(null, "", "/");
  for (const id of Object.keys(renders)) delete renders[id];
});

describe("one router for the whole admin", () => {
  it("re-renders each caller once for a move, and none for a replace that keeps the address", async () => {
    window.history.replaceState(null, "", "/admin/dashboard");
    render(<Admin />);
    await settle();
    for (const id of CALLERS) renders[id] = 0;

    await act(async () => {
      window.history.pushState(null, "", "/admin/media");
    });
    await settle();
    expect(renders).toEqual(Object.fromEntries(CALLERS.map(id => [id, 1])));

    for (const id of CALLERS) renders[id] = 0;
    await act(async () => {
      window.history.replaceState({ library: "toast" }, "", "/admin/media");
    });
    await settle();
    expect(renders).toEqual(Object.fromEntries(CALLERS.map(id => [id, 0])));
  });

  it("gives every caller the same answer, routed once", async () => {
    const answers: Array<ReturnType<typeof useRouter>> = [];
    function Reader() {
      answers.push(useRouter());
      return null;
    }
    window.history.replaceState(null, "", "/admin/users");
    render(
      <>
        <Reader />
        <Reader />
      </>
    );
    await settle();
    const [first, second] = answers.slice(-2);
    expect(first.pathname).toBe("/admin/users");
    expect(first.route).toBe(second.route);
    expect(first.routedAt).toBe(second.routedAt);
  });

  it("resolves again for an explicit location change at the same address, as a plugin's pages arriving asks", async () => {
    const answers: Array<ReturnType<typeof useRouter>> = [];
    function Reader() {
      answers.push(useRouter());
      return null;
    }
    window.history.replaceState(null, "", "/admin/plugins/late/page");
    render(<Reader />);
    await settle();
    const before = answers.at(-1)!.route;

    // What `usePluginPageRegistration` emits once the plugin's routes are in:
    // no move, only "resolve the address again".
    await act(async () => {
      window.dispatchEvent(new Event("locationchange"));
    });
    await settle();

    expect(answers.at(-1)!.route).not.toBe(before);
  });

  it("starts a new visit's clock when the admin is mounted again at the same address", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      const answers: Array<ReturnType<typeof useRouter>> = [];
      function Reader() {
        answers.push(useRouter());
        return null;
      }
      window.history.replaceState(null, "", "/admin/media");
      const first = render(<Reader />);
      await settle();
      expect(answers.at(-1)!.routedAt).toBe(1_000);
      first.unmount();

      // The person leaves the admin and comes back to the same screen later.
      now.mockReturnValue(60_000);
      render(<Reader />);
      await settle();
      expect(answers.at(-1)!.routedAt).toBe(60_000);
    } finally {
      now.mockRestore();
    }
  });
});
