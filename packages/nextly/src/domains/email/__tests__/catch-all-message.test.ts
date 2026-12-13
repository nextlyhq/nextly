/**
 * The message a staging site sends its catch-all address in place of the
 * one it was asked to send: to that one address with no copies, the
 * recipients it was meant for named at the top of its HTML and its text,
 * escaped in the HTML, and everything else as it was.
 */
import { describe, expect, it } from "vitest";

import { toCatchAll, type SendEnvelope } from "../services/recipients";

const envelope: SendEnvelope = {
  to: ["Alice <alice@customer.example>", "bob@customer.example"],
  cc: ["carol@customer.example"],
  bcc: ["dan@customer.example"],
  from: "Harbor Café <hello@harborcafe.com>",
  replyTo: "help@harborcafe.com",
  subject: "Your order",
  html: '<!DOCTYPE html><html><head><title>x</title></head><body class="m"><p>Thanks</p></body></html>',
  text: "Thanks",
};

const destination = {
  address: "qa@harborcafe.com",
  environment: "staging",
};

describe("a message for the catch-all address", () => {
  it("goes to the one address, with no copies", () => {
    const sent = toCatchAll(envelope, destination);
    expect(sent.to).toEqual(["qa@harborcafe.com"]);
    expect(sent.cc).toBeUndefined();
    expect(sent.bcc).toBeUndefined();
  });

  it("names every recipient it was meant for, by line, at the top of its text", () => {
    expect(toCatchAll(envelope, destination).text).toBe(
      "Sent from a staging site to its test inbox. It was meant for:\n" +
        "To: Alice <alice@customer.example>, bob@customer.example\n" +
        "Cc: carol@customer.example\n" +
        "Bcc: dan@customer.example\n\n" +
        "Thanks"
    );
  });

  it("names them first inside the HTML's body, escaped, keeping the document whole", () => {
    const { html } = toCatchAll(envelope, destination);
    expect(
      html.startsWith(
        '<!DOCTYPE html><html><head><title>x</title></head><body class="m"><p>Sent from a staging site'
      )
    ).toBe(true);
    expect(html).toContain(
      "To: Alice &lt;alice@customer.example&gt;, bob@customer.example<br>Cc: carol@customer.example<br>Bcc: dan@customer.example</p><hr><p>Thanks</p></body></html>"
    );
    expect(html).not.toContain("<alice@");
  });

  it("puts the names first in HTML that has no body", () => {
    const { html } = toCatchAll(
      { ...envelope, html: "<p>Thanks</p>", cc: undefined, bcc: [] },
      destination
    );
    expect(html).toBe(
      "<p>Sent from a staging site to its test inbox. It was meant for:<br>" +
        "To: Alice &lt;alice@customer.example&gt;, bob@customer.example</p><hr><p>Thanks</p>"
    );
  });

  it("puts the names after the real body tag, not one in a comment, and past a quoted >", () => {
    const html =
      '<html><!-- a <body> in a comment --><body data-note="a > b" class="m"><p>Thanks</p></body></html>';
    const sent = toCatchAll({ ...envelope, html }, destination);
    expect(
      sent.html.startsWith(
        '<html><!-- a <body> in a comment --><body data-note="a > b" class="m"><p>Sent from a staging site'
      )
    ).toBe(true);
  });

  it("puts the names first, in linear time, when no body tag ever closes", () => {
    const html = "<body ".repeat(20_000);
    const started = performance.now();
    const sent = toCatchAll({ ...envelope, html }, destination);
    // A scan that searched again from each "<body" took seconds here.
    expect(performance.now() - started).toBeLessThan(500);
    expect(sent.html.startsWith("<p>Sent from a staging site")).toBe(true);
    expect(sent.html.endsWith(html)).toBe(true);
  });

  it("keeps the sender, the reply address and the subject, and adds no text where there was none", () => {
    const sent = toCatchAll({ ...envelope, text: undefined }, destination);
    expect(sent).toMatchObject({
      from: envelope.from,
      replyTo: envelope.replyTo,
      subject: envelope.subject,
    });
    expect(sent.text).toBeUndefined();
  });

  it("leaves the message it was given as it was", () => {
    const given = structuredClone(envelope);
    toCatchAll(given, destination);
    expect(given).toEqual(envelope);
  });
});
