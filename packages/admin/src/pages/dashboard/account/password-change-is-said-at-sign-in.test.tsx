// @vitest-environment jsdom
/**
 * After a change of one's own password ended every session, the sign-in page
 * says so, whichever way the browser gets there. The sign-out that follows is
 * one way; another is any other request on the page the server refuses first,
 * which opens the sign-in page as a new page and ends the sign-out half-way.
 *
 * The sign-out, the request layer and the sign-in page are the admin's own;
 * only the server's answers are held here, to be given in each order. The new
 * page is what is drawn after everything of the old one is gone.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The form itself and the frame around it: not what is asked here.
vi.mock("@admin/components/shared/target-slot", () => ({
  TargetSlot: () => <p>sign-in form</p>,
}));
vi.mock("@admin/layout/PublicLayout", () => ({
  PublicLayout: ({ children }: { children: ReactNode }) => children,
}));

const SAID =
  "Your password was changed, and every session was signed out. Sign in with your new password.";

const NEW = "A-new-long-passphrase-3";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const refused = () =>
  json(401, { error: { code: "AUTH_REQUIRED", message: "Sign in first." } });

/** Each request's answer, by the end of its address, given when the test says. */
const waiting = new Map<string, (answer: Response) => void>();
const given = new Map<string, () => Response>();
/** The addresses opened as a new page. */
let opened: string[] = [];
/** The addresses this page moved to without leaving. */
let pushed: string[] = [];

/** The page's own modules, loaded afresh for each test as a page loads them. */
let useAccountPassword: typeof import("./useAccountPassword").useAccountPassword;
let authFetch: typeof import("@admin/lib/api/refreshInterceptor").authFetch;
let forgetPerson: typeof import("@admin/lib/device-memory/device-memory").forgetPerson;

/** Answer the request to `path` that is out. */
async function answer(path: string, response: Response): Promise<void> {
  await vi.waitFor(() => expect(waiting.has(path)).toBe(true));
  await act(async () => {
    waiting.get(path)?.(response);
    waiting.delete(path);
    await Promise.resolve();
  });
}

beforeEach(async () => {
  vi.resetModules();
  toast.dismiss();
  ({ useAccountPassword } = await import("./useAccountPassword"));
  ({ authFetch } = await import("@admin/lib/api/refreshInterceptor"));
  ({ forgetPerson } = await import("@admin/lib/device-memory/device-memory"));
  opened = [];
  pushed = [];
  vi.spyOn(window.history, "pushState").mockImplementation((_s, _t, to) => {
    pushed.push(String(to));
  });
  waiting.clear();
  given.clear();
  given.set("/auth/csrf", () => json(200, { token: "csrf" }));
  window.sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost"
      );
      const path = pathname.replace(/^\/(admin\/)?api/, "");
      const now = given.get(path);
      return now === undefined
        ? new Promise<Response>(resolve => waiting.set(path, resolve))
        : Promise.resolve(now());
    })
  );
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      pathname: "/admin/account",
      search: "",
      origin: "http://localhost",
      get href() {
        return "http://localhost/admin/account";
      },
      set href(value: string) {
        opened.push(value);
      },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The account page's form, sent with a new password. */
function sendChange() {
  const client = new QueryClient();
  const page = renderHook(() => useAccountPassword(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  act(() => {
    page.result.current.setValue("currentPassword", "the-old-passphrase-1");
    page.result.current.setValue("newPassword", NEW);
    page.result.current.setValue("confirmPassword", NEW);
  });
  act(() => page.result.current.submit());
  return page;
}

/** Another request of the page, refused for want of a session. */
async function refuseAnother(): Promise<void> {
  given.set("/another", refused);
  await act(async () => void (await authFetch("/admin/api/another")));
}

/**
 * The sign-in page. As a new page it starts from nothing but what the tab
 * keeps: the admin's modules are loaded afresh.
 */
async function openSignIn(as: "a new page" | "the same page") {
  if (as === "a new page") {
    vi.resetModules();
    // The toast library is not the admin's own module, so it outlives that.
    toast.dismiss();
  }
  const { default: LoginPage } = await import("@admin/pages/(auth)/login");
  const { Toaster } = await import("@admin/components/ui/toaster");
  return render(
    <>
      <LoginPage />
      <Toaster />
    </>
  );
}

const CHANGE = "/auth/change-password";

describe("a change of one's own password", () => {
  it("is said at sign-in where another request is refused before the sign-out is through", async () => {
    const page = sendChange();
    await answer(CHANGE, json(200, {}));
    await refuseAnother();
    expect(opened).toEqual(["/admin/login"]);
    page.unmount();

    await openSignIn("a new page");
    expect(await screen.findAllByText(SAID)).toHaveLength(1);
  });

  it("is said where that request is refused before the change is answered, which it waits for", async () => {
    const page = sendChange();
    await vi.waitFor(() => expect(waiting.has(CHANGE)).toBe(true));
    await refuseAnother();
    expect(opened).toEqual([]);
    await answer(CHANGE, json(200, {}));
    await vi.waitFor(() => expect(opened).toEqual(["/admin/login"]));
    page.unmount();

    await openSignIn("a new page");
    expect(await screen.findAllByText(SAID)).toHaveLength(1);
  });

  it("is said once where the sign-out gets there itself, and not at the next visit", async () => {
    given.set("/auth/logout", () => json(200, {}));
    const page = sendChange();
    await answer(CHANGE, json(200, {}));
    await vi.waitFor(() => expect(pushed).toEqual(["/admin/login"]));
    page.unmount();

    const signIn = await openSignIn("the same page");
    expect(await screen.findAllByText(SAID)).toHaveLength(1);
    expect(screen.queryByText(/logged out successfully/)).toBeNull();
    signIn.unmount();

    await openSignIn("a new page");
    await act(async () => new Promise(done => setTimeout(done, 50)));
    expect(screen.queryByText(SAID)).toBeNull();
  });

  it("is left to the new page by the one that is leaving for it", async () => {
    const page = sendChange();
    await answer(CHANGE, json(200, {}));
    await refuseAnother();
    page.unmount();
    // The page that is leaving draws its own sign-in form for a moment.
    const leaving = await openSignIn("the same page");
    expect(screen.queryByText(SAID)).toBeNull();
    leaving.unmount();

    await openSignIn("a new page");
    expect(await screen.findAllByText(SAID)).toHaveLength(1);
  });

  it("is still said once the person was forgotten, as a session that ended is", async () => {
    const page = sendChange();
    await answer(CHANGE, json(200, {}));
    forgetPerson();
    page.unmount();

    await openSignIn("a new page");
    expect(await screen.findAllByText(SAID)).toHaveLength(1);
  });

  it("is not said where the change was refused, and the refused request goes then", async () => {
    const page = sendChange();
    await vi.waitFor(() => expect(waiting.has(CHANGE)).toBe(true));
    await refuseAnother();
    expect(opened).toEqual([]);
    await answer(
      CHANGE,
      json(500, { error: { code: "INTERNAL_ERROR", message: "Not now." } })
    );
    await vi.waitFor(() => expect(opened).toEqual(["/admin/login"]));
    page.unmount();

    await openSignIn("a new page");
    await act(async () => new Promise(done => setTimeout(done, 50)));
    expect(screen.queryByText(SAID)).toBeNull();
  });
});
