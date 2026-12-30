// @vitest-environment jsdom
/**
 * A form posting to its own page is sent once at a time: while a send is on
 * its way, or an accepted one's next page loads, another press sends nothing
 * more. Its answer ends that, so a form put right goes at the first press.
 */
import { blockPartClassName, type BlockNode } from "@nextlyhq/blocks-engine";
import { act, cleanup, render } from "@testing-library/react";
import {
  Component,
  Fragment,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type FormSendState,
  type PageForms,
} from "../context";

import { form, type FormProps } from "./form";

const DRAWING: FormDrawing = {
  ref: "contact",
  title: "Contact",
  fields: [{ name: "email", label: "Email", kind: "email" }],
  submitText: "Send",
  afterSending: { kind: "message", message: "Thanks." },
  encoding: "urlencoded",
};

const REFUSED: FormSendState = {
  kind: "refused",
  refused: [{ field: 0, name: "email", message: "Enter an email address." }],
  answers: { email: ["ada"] },
};
const FAILED: FormSendState = { kind: "go", location: "#form-f1-failed" };
const SENT_HERE: FormSendState = {
  kind: "go",
  location: "#form-f1-sent",
  sent: true,
};

/**
 * The sends no answer was given to yet, the longest wait first. React draws
 * an answer once every send on its way has one, so a test leaves none.
 */
const waiting: ((answer: FormSendState) => void)[] = [];

/** A server that answers when the test says so: the sends it was given, by form. */
function slowServer() {
  const posts: string[] = [];
  return {
    posts,
    send: (_previous: FormSendState, posted: FormData) => {
      posts.push(String(posted.get("_node")));
      return new Promise<FormSendState>(resolve => waiting.push(resolve));
    },
    /** Answers every send on its way. */
    answer: async (answer: FormSendState) => {
      await act(async () => {
        for (const give of waiting.splice(0)) {
          give(answer === null ? null : { ...answer });
        }
        await settled();
      });
    },
  };
}

/** The turns React needs to take a press or an answer in. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

/** The Form blocks `ids`, on one page whose posts `send` takes. */
async function drawn(
  send: (p: FormSendState, d: FormData) => Promise<FormSendState>,
  ids: readonly string[] = ["f1"],
  Around: ComponentType<{ children: ReactNode }> = Fragment
): Promise<HTMLFormElement[]> {
  const forms: PageForms = {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/contact",
    describe: () => Promise.resolve(DRAWING),
    send: { action: send, page: "/contact" },
  };
  const elements = await Promise.all(
    ids.map(async id => {
      const node: BlockNode = {
        id,
        type: "core/form",
        version: 3,
        props: { form: { provider: "acme", ref: "contact" } },
      };
      return form.render({
        props: node.props as FormProps,
        node,
        ctx: createStandaloneContext({ forms }),
        className: "nx-form",
        partClass: part => `nx-form__${part}`,
        renderSlot: () => null,
      }) as Promise<ReactElement>;
    })
  );
  let page: HTMLElement | undefined;
  await act(async () => {
    page = render(
      elements.map((element, at) => <Around key={ids[at]}>{element}</Around>)
    ).container;
  });
  return [...(page?.querySelectorAll("form") ?? [])];
}

const buttonOf = (sending: HTMLFormElement): HTMLButtonElement => {
  const button = sending.querySelector<HTMLButtonElement>(
    'button[type="submit"]'
  );
  if (button === null) throw new Error("no button to press");
  return button;
};

/** What says that the form is being sent: on the form, and on its button. */
const marks = (sending: HTMLFormElement) => [
  sending.getAttribute("aria-busy"),
  buttonOf(sending).getAttribute("aria-disabled"),
];

/** Press the form's button `times`, as fast as a visitor's double press comes. */
async function press(sending: HTMLFormElement, times = 1): Promise<void> {
  // The answers here are the server's to refuse, not the browser's.
  sending.noValidate = true;
  await act(async () => {
    for (let time = 0; time < times; time++) buttonOf(sending).click();
    await settled();
  });
}

afterEach(async () => {
  await act(async () => {
    for (const give of waiting.splice(0)) give(null);
    await settled();
  });
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("a form on its own page, pressed again", () => {
  it("is sent once by a double press, and by a press while the first is on its way", async () => {
    const server = slowServer();
    const [contact] = await drawn(server.send);

    await press(contact, 2);
    await press(contact);
    expect(server.posts).toEqual(["f1"]);

    // A press kept back is dropped, not sent once the answer is there.
    await server.answer(SENT_HERE);
    expect(server.posts).toEqual(["f1"]);
    expect(window.location.hash).toBe("#form-f1-sent");
  });

  it("shows from the press on that it is being sent, and leaves its button in reach", async () => {
    const server = slowServer();
    const [contact] = await drawn(server.send);
    expect(marks(contact)).toEqual([null, null]);

    buttonOf(contact).focus();
    contact.noValidate = true;
    buttonOf(contact).click();
    // Before React has drawn anything.
    expect(marks(contact)).toEqual(["true", "true"]);
    await press(contact);
    expect(marks(contact)).toEqual(["true", "true"]);
    expect(buttonOf(contact).disabled).toBe(false);
    expect(document.activeElement).toBe(buttonOf(contact));

    await server.answer(REFUSED);
    expect(marks(contact)).toEqual([null, null]);
  });

  it("is drawn by a rule any style of the site's wins over", async () => {
    const { send } = slowServer();
    await drawn(send);
    const rule = [...document.querySelectorAll("style")]
      .map(style => style.textContent ?? "")
      .find(css => css.includes("nx-form-sending"));
    expect(rule).toContain(
      `:where(form[aria-busy="true"]>.${blockPartClassName("core/form", "submit")})`
    );
    expect(rule).toContain("prefers-reduced-motion:reduce");
  });

  it.each([
    ["refused", REFUSED],
    ["failing", FAILED],
  ])("goes at the first press after a %s send", async (_what, answer) => {
    const server = slowServer();
    const [contact] = await drawn(server.send);
    await press(contact, 2);
    await server.answer(answer);

    await press(contact);
    expect(server.posts).toEqual(["f1", "f1"]);
    await server.answer(answer);
    await press(contact, 2);
    expect(server.posts).toEqual(["f1", "f1", "f1"]);
  });

  it("holds back no other form of the page", async () => {
    const server = slowServer();
    const [first, second] = await drawn(server.send, ["f1", "f2"]);

    await press(first, 2);
    await press(second, 2);
    expect(server.posts).toEqual(["f1", "f2"]);
    expect(marks(second)).toEqual(["true", "true"]);

    await server.answer(REFUSED);
    await press(first);
    await press(second);
    expect(server.posts).toEqual(["f1", "f2", "f1", "f2"]);
  });
});

describe("a send that gets no answer", () => {
  /** What a site draws where a page's send broke, and its way back. */
  class Broke extends Component<
    { readonly children: ReactNode },
    { readonly broke: boolean }
  > {
    override state = { broke: false };
    static getDerivedStateFromError() {
      return { broke: true };
    }
    override render() {
      return this.state.broke ? (
        <button type="button" onClick={() => this.setState({ broke: false })}>
          Try again
        </button>
      ) : (
        this.props.children
      );
    }
  }

  it("ends in the site's own error, whose way back draws a form that can be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const posts: string[] = [];
    let drop: (why: Error) => void = () => undefined;
    const send = (_previous: FormSendState, posted: FormData) => {
      posts.push(String(posted.get("_node")));
      return new Promise<FormSendState>((_resolve, reject) => {
        drop = reject;
      });
    };
    const [contact] = await drawn(send, ["f1"], Broke);
    await press(contact, 2);
    await act(async () => {
      drop(new TypeError("Failed to fetch"));
      await settled();
    });
    expect(document.querySelector("form")).toBeNull();

    await act(async () => {
      document.querySelector("button")?.click();
      await settled();
    });
    const again = document.querySelector("form") as HTMLFormElement;
    expect(marks(again)).toEqual([null, null]);
    await press(again, 2);
    expect(posts).toEqual(["f1", "f1"]);
    await act(async () => {
      drop(new TypeError("Failed to fetch"));
      await settled();
    });
  });
});

describe("a script of the page's own that refuses a press", () => {
  it("leaves the form ready: the next press it lets through goes, once", async () => {
    const server = slowServer();
    const [contact] = await drawn(server.send);
    // As a site's own check of an answer does.
    let good = false;
    contact.addEventListener("submit", event => {
      if (!good) event.preventDefault();
    });

    await press(contact, 2);
    expect(server.posts).toEqual([]);
    expect(marks(contact)).toEqual([null, null]);
    good = true;
    await press(contact, 2);
    expect(server.posts).toEqual(["f1"]);
  });
});

describe("an accepted form whose next page is loading", () => {
  /**
   * How often the page was told to load another one from here on: jsdom
   * loads none, and reports each time.
   */
  function pageLoads(): () => number {
    let loads = 0;
    const { virtualConsole } = (
      globalThis as unknown as {
        jsdom: {
          virtualConsole: {
            on: (event: "jsdomError", heard: (error: Error) => void) => void;
          };
        };
      }
    ).jsdom;
    virtualConsole.on("jsdomError", ({ message }) => {
      if (message.includes("navigation to another Document")) loads += 1;
    });
    return () => loads;
  }
  const SENT_ELSEWHERE: FormSendState = {
    kind: "go",
    location: "/thanks",
    sent: true,
  };

  it("isn't sent again by another press, which goes on to that page", async () => {
    const server = slowServer();
    const [contact] = await drawn(server.send);
    const loads = pageLoads();
    await press(contact);
    await server.answer(SENT_ELSEWHERE);
    expect(loads()).toBe(1);
    expect(marks(contact)).toEqual(["true", "true"]);

    await press(contact);
    expect(server.posts).toEqual(["f1"]);
    expect(loads()).toBe(2);
  });

  it("can be sent again once the visitor comes back to it", async () => {
    const server = slowServer();
    const [contact] = await drawn(server.send);
    const loads = pageLoads();
    await press(contact);
    await server.answer(SENT_ELSEWHERE);

    // The page as the browser kept it, shown again by a move back.
    const back = new Event("pageshow");
    Object.defineProperty(back, "persisted", { value: true });
    window.dispatchEvent(back);
    expect(marks(contact)).toEqual([null, null]);
    await press(contact, 2);
    expect(server.posts).toEqual(["f1", "f1"]);
    // Its new send is on its way: the press after it leads nowhere.
    expect(loads()).toBe(1);
  });
});

describe("a spam check that holds a press until its token is there", () => {
  /**
   * As the forms plugin's script does: a press without a token is held and
   * made again once there is one, a token is spent by the send it goes with,
   * and the next is asked for at once.
   */
  function spamCheck(sending: HTMLFormElement) {
    let token = "";
    let held = false;
    sending.addEventListener("submit", event => {
      if (token === "") {
        event.preventDefault();
        held = true;
      } else {
        setTimeout(() => (token = ""), 0);
      }
    });
    return async (next: string) => {
      await act(async () => {
        token = next;
        if (held) {
          held = false;
          sending.requestSubmit();
        }
        await settled();
      });
    };
  }

  it("is one send, pressed while the token is slow, while it is sent and as the next token comes", async () => {
    const server = slowServer();
    const [contact] = await drawn(server.send);
    const tokenIs = spamCheck(contact);

    await press(contact, 2);
    expect(server.posts).toEqual([]);
    await tokenIs("first");
    expect(server.posts).toEqual(["f1"]);
    expect(marks(contact)).toEqual(["true", "true"]);

    // The first token is spent: a press the check heard of now would be held,
    // and be a good new send once the next token is there.
    await press(contact);
    await tokenIs("second");
    await server.answer(SENT_HERE);
    await tokenIs("third");
    expect(server.posts).toEqual(["f1"]);
  });

  it("sends a corrected form with the next token, at one press", async () => {
    const server = slowServer();
    const [contact] = await drawn(server.send);
    const tokenIs = spamCheck(contact);
    await tokenIs("first");
    await press(contact, 2);
    await server.answer(REFUSED);

    await press(contact);
    expect(server.posts).toEqual(["f1"]);
    await tokenIs("second");
    expect(server.posts).toEqual(["f1", "f1"]);
  });
});
