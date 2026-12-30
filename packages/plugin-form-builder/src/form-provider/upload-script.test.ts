// @vitest-environment jsdom
/**
 * The page script's file uploads, run in a document with the browser's
 * upload request stood in for: each file uploads as it is picked, shows its
 * progress, can be removed or tried again, and the form sends the uploaded
 * files' ids, holding a send made while one is still uploading.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { tooLargeMessage } from "../utils/upload-rules";
import { visitorWordsFor } from "../utils/visitor-words";

import { UPLOAD_SCRIPT } from "./upload-script";

/** One upload request the script made, answered by the test. */
class FakeRequest {
  static made: FakeRequest[] = [];
  method = "";
  url = "";
  body: FormData | undefined;
  status = 0;
  responseText = "";
  aborted = false;
  private listeners = new Map<string, (() => void)[]>();
  private uploadListeners = new Map<string, ((event: unknown) => void)[]>();
  upload = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      this.uploadListeners.set(type, [
        ...(this.uploadListeners.get(type) ?? []),
        listener,
      ]);
    },
  };
  constructor() {
    FakeRequest.made.push(this);
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  send(body: FormData): void {
    this.body = body;
  }
  abort(): void {
    this.aborted = true;
  }
  progress(loaded: number, total: number): void {
    for (const listener of this.uploadListeners.get("progress") ?? []) {
      listener({ lengthComputable: true, loaded, total });
    }
  }
  answer(status: number, body: unknown): void {
    this.status = status;
    this.responseText = JSON.stringify(body);
    for (const listener of this.listeners.get("load") ?? []) listener();
  }
  fail(): void {
    for (const listener of this.listeners.get("error") ?? []) listener();
  }
}

const observers: MutationObserver[] = [];
const NativeObserver = window.MutationObserver;

beforeEach(() => {
  FakeRequest.made = [];
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
  window.MutationObserver = class extends NativeObserver {
    constructor(callback: MutationCallback) {
      super(callback);
      observers.push(this);
    }
  };
});

afterEach(() => {
  for (const observer of observers.splice(0)) observer.disconnect();
  window.MutationObserver = NativeObserver;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

/** A page form with one file field, as the Form block draws it. */
function page(
  options: {
    multiple?: boolean;
    required?: boolean;
    maxSize?: number;
    sizeMessage?: string;
  } = {}
) {
  document.body.innerHTML = `
    <form method="post" enctype="multipart/form-data" action="/send">
      <div>
        <label for="f-field-0">CV</label>
        <input id="f-field-0" type="file" name="cv"
          ${options.multiple ? "multiple" : ""}
          ${options.required ? "required" : ""}
          aria-describedby="f-field-0-error"
          data-forms-upload="/admin/api/forms/contact/upload"
          ${options.multiple ? 'data-forms-max-files="3"' : ""}
          ${options.maxSize ? `data-forms-max-size="${options.maxSize}"` : ""}
          ${options.sizeMessage ? `data-forms-size-message="${options.sizeMessage}"` : ""}>
        <p id="f-field-0-error" hidden></p>
      </div>
      <button type="submit">Send</button>
    </form>`;
  new Function(UPLOAD_SCRIPT)();
  const input = document.querySelector<HTMLInputElement>("#f-field-0")!;
  const form = document.querySelector("form")!;
  return { input, form };
}

function file(name: string, size = 10): File {
  return new File(["x".repeat(size)], name, { type: "application/pdf" });
}

/** Picks `files` in the input, as a visitor does. */
function pick(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

const live = () =>
  document.querySelector("[aria-live=polite]")?.textContent ?? "";
const posted = (form: HTMLFormElement) =>
  [...form.querySelectorAll<HTMLInputElement>("input[type=hidden]")].map(
    input => [input.name, input.value]
  );

describe("a page form's files, uploaded as they are picked", () => {
  it("adds nothing to the page until a file is picked, so the page's hydration sees what the server drew", () => {
    const { form } = page();
    expect(form.querySelector("ul")).toBeNull();
    expect(document.querySelector("[aria-live]")).toBeNull();
    expect(document.getElementById("nextly-forms-files-style")).toBeNull();
  });

  it("uploads a picked file at once to the form's upload address, showing its progress", () => {
    const { input } = page();
    pick(input, [file("cv.pdf")]);

    const [request] = FakeRequest.made;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/admin/api/forms/contact/upload");
    expect(request?.body?.get("field")).toBe("cv");
    expect((request?.body?.get("file") as File | undefined)?.name).toBe(
      "cv.pdf"
    );

    const bar = document.querySelector("progress")!;
    expect(bar.getAttribute("aria-label")).toBe("Uploading cv.pdf");
    request?.progress(40, 100);
    expect(bar.value).toBe(40);
    expect(document.body.textContent).toContain("40%");
    expect(live()).toContain("Uploading cv.pdf");
  });

  it("sends the uploaded file's id in the field's name, never its bytes, once it is uploaded", () => {
    const { input, form } = page({ required: true });
    pick(input, [file("cv.pdf")]);
    FakeRequest.made[0]?.answer(201, {
      message: "File uploaded.",
      fileId: "u1",
    });

    expect(posted(form)).toEqual([["cv", "u1"]]);
    // The input no longer posts a file, nor holds the send for want of one.
    expect(input.hasAttribute("name")).toBe(false);
    expect(input.required).toBe(false);
    expect(document.body.textContent).toContain("Uploaded");
    expect(live()).toContain("cv.pdf uploaded");
  });

  it("removes a file: an upload in flight is stopped, and the input posts and is required again", () => {
    const { input, form } = page({ required: true });
    pick(input, [file("cv.pdf")]);
    const request = FakeRequest.made[0]!;
    const remove = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove cv.pdf"]'
    )!;
    remove.click();

    expect(request.aborted).toBe(true);
    expect(document.querySelector("progress")).toBeNull();
    expect(posted(form)).toEqual([]);
    expect(input.getAttribute("name")).toBe("cv");
    expect(input.required).toBe(true);
    // Focus goes back to the field, the last file gone.
    expect(document.activeElement).toBe(input);
    expect(live()).toContain("cv.pdf removed");
  });

  it("offers to try again after a failed connection, and only removal after a refusal", () => {
    const { input } = page({ multiple: true });
    pick(input, [file("a.pdf"), file("b.pdf")]);
    const [first, second] = FakeRequest.made;
    first?.fail();
    // The upload route's refusal of a file: a validation error, its reason
    // under `data.errors`.
    second?.answer(400, {
      error: {
        code: "VALIDATION_ERROR",
        message: "Validation failed.",
        data: {
          errors: [
            {
              path: "file",
              code: "TYPE_NOT_ACCEPTED",
              message: "This file type is not allowed.",
            },
          ],
        },
      },
    });

    const retryA = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Try uploading a.pdf again"]'
    )!;
    expect(retryA.hidden).toBe(false);
    expect(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="Try uploading b.pdf again"]'
      )?.hidden
    ).toBe(true);
    expect(document.body.textContent).toContain(
      "This file type is not allowed."
    );

    retryA.click();
    expect(FakeRequest.made).toHaveLength(3);
    FakeRequest.made[2]?.answer(201, { fileId: "u-a" });
    expect(document.body.textContent).toContain("Uploaded");
  });

  it("holds a send made while a file uploads, and sends once it finishes", () => {
    const { input, form } = page();
    const requestSubmit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    pick(input, [file("cv.pdf")]);

    const send = new Event("submit", { cancelable: true });
    form.dispatchEvent(send);
    expect(send.defaultPrevented).toBe(true);
    expect(form.querySelector('button[type="submit"]')?.textContent).toBe(
      "Uploading files…"
    );

    FakeRequest.made[0]?.answer(201, { fileId: "u1" });
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(form.querySelector('button[type="submit"]')?.textContent).toBe(
      "Send"
    );
  });

  it("keeps a held send waiting while a single file field's file is replaced", () => {
    const { input, form } = page();
    const requestSubmit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    pick(input, [file("first.pdf")]);
    form.dispatchEvent(new Event("submit", { cancelable: true }));

    pick(input, [file("second.pdf")]);
    expect(requestSubmit).not.toHaveBeenCalled();
    FakeRequest.made[1]?.answer(201, { fileId: "u2" });
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(posted(form)).toEqual([["cv", "u2"]]);
  });

  it("sends a held form whose control is named like the form's own send method", () => {
    const { input, form } = page();
    const named = document.createElement("input");
    named.type = "hidden";
    named.name = "requestSubmit";
    form.append(named);
    const requestSubmit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    pick(input, [file("cv.pdf")]);
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    FakeRequest.made[0]?.answer(201, { fileId: "u1" });
    expect(requestSubmit).toHaveBeenCalledTimes(1);
  });

  it("does not send while a file failed, and says so", () => {
    const { input, form } = page();
    pick(input, [file("cv.pdf")]);
    FakeRequest.made[0]?.fail();

    const send = new Event("submit", { cancelable: true });
    form.dispatchEvent(send);
    expect(send.defaultPrevented).toBe(true);
    expect(live()).toContain("try them again or remove them");
  });

  it("refuses a file larger than the field takes before sending it, in the server's words, offering only removal", () => {
    const FOUR_MB = 4 * 1024 * 1024;
    // The sentence the server refuses such a file with, as the form's
    // description hands it to the page.
    const sentence = tooLargeMessage(FOUR_MB, visitorWordsFor("fr"));
    const { input } = page({ maxSize: FOUR_MB, sizeMessage: sentence });
    pick(input, [file("huge.pdf", FOUR_MB + 1)]);
    expect(FakeRequest.made).toHaveLength(0);
    expect(sentence).toBe(
      "Ce fichier est trop volumineux. Veuillez choisir un fichier de 4 MB maximum."
    );
    expect(document.body.textContent).toContain(sentence);
    expect(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="Try uploading huge.pdf again"]'
      )?.hidden
    ).toBe(true);
  });

  it("says the server's own words when it refuses a file for its size, naming the limit it holds now", () => {
    const words = visitorWordsFor("de");
    const { input } = page({
      maxSize: 4 * 1024 * 1024,
      sizeMessage: tooLargeMessage(4 * 1024 * 1024, words),
    });
    pick(input, [file("cv.pdf")]);
    // The author lowered the field's limit after the page was drawn: the
    // route judges the file by the field as it is now, in the page's
    // language, which the upload address names.
    const now = tooLargeMessage(2 * 1024 * 1024, words);
    FakeRequest.made[0]?.answer(400, {
      error: {
        message: "Validation failed.",
        data: {
          errors: [{ path: "file", code: "SIZE_EXCEEDED", message: now }],
        },
      },
    });
    expect(now).toBe("Diese Datei ist zu groß. Wähle eine Datei bis 2 MB aus.");
    expect(document.body.textContent).toContain(now);
    expect(document.body.textContent).not.toContain("bis 4 MB");
    expect(live()).toContain(now);
  });

  it("says the page's sentence when the server refuses a file for its size without words of its own", () => {
    const sentence = tooLargeMessage(4 * 1024 * 1024, visitorWordsFor("de"));
    const { input } = page({ sizeMessage: sentence });
    pick(input, [file("cv.pdf")]);
    FakeRequest.made[0]?.answer(400, {
      error: {
        message: "Validation failed.",
        data: { errors: [{ path: "file", code: "SIZE_EXCEEDED" }] },
      },
    });
    expect(document.body.textContent).toContain(sentence);
    expect(document.body.textContent).not.toContain("Validation failed.");
  });

  it("replaces a single file field's file, and keeps a multiple field to its most", () => {
    const single = page();
    pick(single.input, [file("one.pdf")]);
    pick(single.input, [file("two.pdf")]);
    expect(FakeRequest.made[0]?.aborted).toBe(true);
    expect(document.querySelectorAll("progress")).toHaveLength(1);

    document.body.innerHTML = "";
    FakeRequest.made = [];
    const many = page({ multiple: true });
    pick(many.input, [
      file("1.pdf"),
      file("2.pdf"),
      file("3.pdf"),
      file("4.pdf"),
    ]);
    expect(FakeRequest.made).toHaveLength(3);
    expect(live()).toContain("at most 3 files");
  });
});
