/**
 * The words every own-design surface shares: a collection's name inside a
 * sentence, when an own design was last edited, and the template dialog's
 * Article line, which names only the parts the start connects.
 */
import { describe, expect, it, vi } from "vitest";

import type { EntryDesignsResponse } from "../templates/entry-designs-contract";

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({}));

const {
  editedWhen,
  inSentence,
  OWN_DESIGN_WORDS,
  pickableTemplates,
  pickedTemplateOf,
  TEMPLATE_CREATE_WORDS,
} = await import("./entry-designs-client");

describe("inSentence", () => {
  it("lowercases an ordinary word, and keeps a name or an acronym", () => {
    expect(inSentence("Post")).toBe("post");
    expect(inSentence("Blog post")).toBe("blog post");
    expect(inSentence("FAQ")).toBe("FAQ");
    expect(inSentence("iPhone guide")).toBe("iPhone guide");
    expect(inSentence("")).toBe("");
  });

  it("is what the offer says", () => {
    expect(OWN_DESIGN_WORDS.anotherTemplate("FAQs")).toBe(
      "Another template for FAQs…"
    );
    expect(OWN_DESIGN_WORDS.someHave(1, "Post", "Posts")).toBe(
      "1 post has its own design"
    );
    expect(OWN_DESIGN_WORDS.someHave(3, "Post", "Posts")).toBe(
      "3 posts have their own design"
    );
  });
});

describe("the templates an entry picks among", () => {
  const response = (picks: Record<string, string>) => ({
    items: [],
    meta: {
      template: { id: "t1", title: "Jobs", status: "published" as const },
      alternates: [
        { id: "a1", title: "Jobs · Featured", status: "published" as const },
      ],
      picks,
    },
  });

  it("lists the default first, marked, then the alternates", () => {
    expect(
      pickableTemplates(response({}) as unknown as EntryDesignsResponse).map(
        template => [template.id, template.isDefault]
      )
    ).toEqual([
      ["t1", true],
      ["a1", false],
    ]);
  });

  it("names the one an entry picked, else the default, a pick of one gone included", () => {
    const of = (picks: Record<string, string>, entry: string) =>
      pickedTemplateOf(
        response(picks) as unknown as EntryDesignsResponse,
        entry
      )?.id;
    expect(of({ p1: "a1" }, "p1")).toBe("a1");
    expect(of({ p1: "a1" }, "p2")).toBe("t1");
    expect(of({ p1: "gone" }, "p1")).toBe("t1");
    // The default's own id is no pick: it is chosen as none.
    expect(of({ p1: "t1" }, "p1")).toBe("t1");
  });
});

describe("a template named in a sentence", () => {
  it("is named once, whether or not its title ends in the word", () => {
    expect(OWN_DESIGN_WORDS.openTemplate("Blog post")).toBe(
      "Open the Blog post template"
    );
    // A new template's own title, "<Singular> template".
    expect(OWN_DESIGN_WORDS.openTemplate("Post template")).toBe(
      "Open the Post template"
    );
    // Only the word itself: a title merely ending in the letters keeps it.
    expect(OWN_DESIGN_WORDS.openTemplate("Stenciltemplate")).toBe(
      "Open the Stenciltemplate template"
    );
  });

  it("is how every sentence naming the template says it", () => {
    expect(OWN_DESIGN_WORDS.openTemplate("Post template")).toBe(
      "Open the Post template"
    );
    expect(OWN_DESIGN_WORDS.unpublishedWarning("Post template")).toBe(
      "Visitors still see the Post template until you publish this design."
    );
    expect(OWN_DESIGN_WORDS.publishedSays("Post", "Post template")).toBe(
      "Visitors see this post's own design. Changes to the Post template don't reach it."
    );
    expect(
      OWN_DESIGN_WORDS.removeSays("Field notes", "Post template", "Posts")
    ).toBe(
      '"Field notes" will be shown with the Post template again. The own design and its history are deleted.'
    );
    expect(OWN_DESIGN_WORDS.unpublishedExplained("Post template")).toBe(
      "Not published yet: visitors see the Post template"
    );
  });
});

describe("editedWhen", () => {
  const now = new Date(2026, 10, 7, 15, 0);

  it("says today and yesterday by the calendar day, not by 24 hours", () => {
    expect(editedWhen(new Date(2026, 10, 7, 0, 5).toISOString(), now)).toBe(
      "today"
    );
    expect(editedWhen(new Date(2026, 10, 6, 23, 55).toISOString(), now)).toBe(
      "yesterday"
    );
  });

  it("says the date further back, and nothing where the row says nothing", () => {
    expect(editedWhen(new Date(2026, 9, 30, 9).toISOString(), now)).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
        new Date(2026, 9, 30, 9)
      )
    );
    expect(editedWhen(null, now)).toBeNull();
    expect(editedWhen("not a date", now)).toBeNull();
  });
});

describe("the dialog's Article line", () => {
  const says = TEMPLATE_CREATE_WORDS.articleSays;

  it("names every part the start connects, in order", () => {
    expect(says(["title", "image", "date", "body"])).toBe(
      "Title, image, date and body, already connected"
    );
  });

  it("names only the parts the collection's fields fill", () => {
    expect(says(["title", "date", "body"])).toBe(
      "Title, date and body, already connected"
    );
    expect(says(["image", "body"])).toBe("Image and body, already connected");
    expect(says(["body"])).toBe("Body, already connected");
  });

  it("names every part until the site has said which", () => {
    expect(says(null)).toBe("Title, image, date and body, already connected");
  });

  it("says Blank's line where nothing would be connected, since the start is then empty", () => {
    expect(says([])).toBe(TEMPLATE_CREATE_WORDS.blankSays);
  });
});
