/**
 * A form's conditional file fields on a page builder page, with the
 * uploads' part of the plugin's module: a send held while a file uploads,
 * and a failed upload, as a condition shows and hides the field. Drawn and
 * run as `condition-script.test-page` describes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../handlers/submit-form", () => ({ submitForm: vi.fn() }));

import {
  forDelivery,
  forgetPage,
  formOf,
  page,
  pickFile,
  sendCounter,
  uploads,
  when,
  windowOf,
} from "./condition-script.test-page";

afterEach(forgetPage);

describe("a send held while a file uploads", () => {
  it("is let go when the field is hidden and sent, never made again once the upload ends", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    const counter = sendCounter(on.form);
    on.choice("method", "delivery").click();
    pickFile(on.control("plan"), "plan.pdf");
    // Must-be-found: the upload holds the send.
    counter.send();
    expect(counter.sent()).toBe(0);
    on.choice("method", "pickup").click();
    counter.send();
    expect(counter.sent()).toBe(1);
    uploads[0]?.done("file-1");
    // The visitor's one send went; the upload's end makes no other.
    expect(counter.sent()).toBe(1);
  });

  it("is made once the hidden field's upload fails, which no longer holds it", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    const counter = sendCounter(on.form);
    on.choice("method", "delivery").click();
    pickFile(on.control("plan"), "plan.pdf");
    counter.send();
    expect(counter.sent()).toBe(0);
    // Hidden while its upload runs, and the upload then fails.
    on.choice("method", "pickup").click();
    uploads[0]?.failed();
    // The send the visitor asked for goes, once.
    expect(counter.sent()).toBe(1);
  });

  it("judges the fields reading the upload before the send is made again", async () => {
    const row = formOf([
      { type: "file", name: "plan", label: "Floor plan" },
      {
        type: "text",
        name: "notes",
        label: "Notes on the plan",
        required: true,
        conditionalLogic: when([{ field: "plan", comparison: "isNotEmpty" }]),
      },
    ]);
    const on = await page(row);
    const counter = sendCounter(on.form);
    pickFile(on.control("plan"), "plan.pdf");
    counter.send();
    expect(counter.sent()).toBe(0);
    uploads[0]?.done("file-1");
    // Uploaded, the plan shows the notes, which are asked for first.
    expect(on.hidden()).toEqual(new Set());
    expect(counter.sent()).toBe(0);
    expect(on.control("notes").validity.valid).toBe(false);
  });
});

describe("a file field whose upload failed", () => {
  it("holds no send while its field is hidden, and holds it again once it shows", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        // Smaller than the file picked, so it is refused before it is sent.
        maxFileSize: 1,
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    const win = windowOf();
    const input = on.control("plan");
    // Must-be-found: the uploads' part readies the field.
    expect(input.dataset.formsUpload).toBeDefined();
    on.choice("method", "delivery").click();
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [
        new win.File(["too big"], "plan.pdf", { type: "application/pdf" }),
      ],
    });
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    /** Whether a send now is held. */
    const held = () => {
      const send = new win.Event("submit", { bubbles: true, cancelable: true });
      on.form.dispatchEvent(send);
      return send.defaultPrevented;
    };
    // Shown, the failed file holds the send, as it always has.
    expect(held()).toBe(true);
    on.choice("method", "pickup").click();
    const before = win.document.activeElement;
    expect(held()).toBe(false);
    // Nothing out of sight is focused.
    expect(win.document.activeElement).toBe(before);
    on.choice("method", "delivery").click();
    expect(held()).toBe(true);
  });
});
