// @vitest-environment jsdom
/**
 * A provider's form in the page's language, and refused without script: the
 * words the block would otherwise write itself come from the provider's
 * description, and each field carries why the server may refuse it, shown
 * beside it when the address the visitor comes back to names it.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type PageForms,
} from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from "./index";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

const FRENCH: FormDrawing = {
  ref: "contact",
  title: "Contact",
  fields: [
    { name: "email", label: "E-mail", kind: "email", required: true },
    {
      name: "where",
      label: "Où",
      kind: "select",
      options: [
        { value: "north", label: "Nord" },
        { value: "south", label: "Sud" },
      ],
    },
    {
      name: "toppings",
      label: "Garnitures",
      kind: "checkbox",
      required: true,
      options: [
        { value: "ham", label: "Jambon" },
        { value: "egg", label: "Œuf" },
      ],
      refusal: "Choisissez-en au moins une.",
    },
  ],
  submitText: "Envoyer",
  afterSending: { kind: "message", message: "Merci." },
  encoding: "urlencoded",
  words: {
    choose: "Choisissez…",
    required: "obligatoire",
    requiredNote: "Obligatoire",
    invalid: "Certaines réponses n'ont pas été acceptées.",
    refused: "Vérifiez cette réponse.",
  },
};

function forms(drawing: FormDrawing): PageForms {
  return {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/contact",
    describe: () => Promise.resolve(drawing),
  };
}

async function page(drawing: FormDrawing): Promise<string> {
  const element = (
    <PageRenderer
      document={{
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [
          {
            id: "f1",
            type: "core/form",
            version: 2,
            props: { form: { provider: "acme", ref: "contact" } },
          },
        ],
      }}
      blocks={blocks}
      context={createStandaloneContext({ forms: forms(drawing), locale: "fr" })}
    />
  );
  // Streamed whole: the page renderer reads the provider before it draws.
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return await new Response(stream).text();
}

describe("a provider's form in the page's language", () => {
  it("draws the provider's words where the block would write its own", async () => {
    const out = await page(FRENCH);
    expect(out).toContain('<option value="" selected="">Choisissez…</option>');
    expect(out).not.toContain("Choose…");
    expect(out).toContain(" (obligatoire)");
    expect(out).not.toContain("(required)");
    expect(out).toContain("* Obligatoire");
    expect(out).toContain("Certaines réponses n&#x27;ont pas été acceptées.");
  });
});

describe("a form refused without script", () => {
  /** The element drawn with `id`, whole, or "" where there is none. */
  const element = (out: string, id: string): string =>
    new RegExp(`<p[^>]*id="${id}"[^>]*>.*?</p>`).exec(out)?.[0] ?? "";

  it("draws, beside each field, why it was refused, for the address to name", async () => {
    const out = await page(FRENCH);
    // The third field's own reason, a target the receiver's address names,
    // after its label for a screen reader.
    const own = element(out, "form-f1-invalid-2");
    expect(own).toContain("Choisissez-en au moins une.");
    expect(own).toMatch(/<span class="[^"]*spoken[^"]*">Garnitures: <\/span>/);
    // A field with no reason of its own takes the form's general words.
    expect(element(out, "form-f1-invalid-0")).toContain(
      "Vérifiez cette réponse."
    );
  });

  it("puts focus on the reason the address names, and hides the rest", async () => {
    const out = await page(FRENCH);
    expect(element(out, "form-f1-invalid-1")).toContain('tabindex="-1"');
    expect(out).toContain("[data-nx-form-refusal]:not(:target){display:none}");
  });

  it("never names a reason in a control's description, so no control reads as refused", async () => {
    const out = await page(FRENCH);
    // Must-be-found: the reasons are drawn.
    expect(out).toContain('id="form-f1-invalid-0"');
    expect(out).not.toMatch(/aria-describedby="[^"]*form-f1-invalid/);
  });
});
