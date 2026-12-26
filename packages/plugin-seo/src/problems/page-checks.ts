/**
 * The checks the problem list runs on one page, from what is already known
 * about it: its answer as the resolver works it out (so a value a lower
 * level supplies correctly is never reported empty), its share image and
 * structured data problems, the images its content shows and the links in
 * it that lead nowhere. Pure: what each fact holds is gathered elsewhere.
 *
 * @module problems/page-checks
 */
import type { LanguageCodeProblem } from "../languages/hreflang";
import { standingOf } from "../languages/versions";
import type { SeoAnswer, Sourced } from "../resolver/order";
import type { ShareImageProblem } from "../social/problems";
import { DETAIL_LABELS } from "../structured-data/catalog";
import type { StructuredDataProblem } from "../structured-data/graph";

import {
  WHOLE_SITE,
  type Problem,
  type ProblemFix,
  type ProblemKind,
  type ProblemSubject,
} from "./contract";
import { textChecks, type TextCheck } from "./text-checks";
import { charactersText, widthText } from "./text-width";

/** An image a page's content shows, and the alt text it is shown with. */
export interface ImageFact {
  /** The page's top-level field the image is in. */
  field: string;
  /** What the list names it by: its file name, or its address. */
  name: string;
  /** Kept in the media library, where its alt text is set. */
  media: boolean;
  /** Its alt text as stored; anything but text is none. */
  alt: unknown;
  /** Marked as purely decorative, so an empty alt text is right. */
  decorative?: boolean;
}

/** A link in a page's content to an address on the site no page holds. */
export interface LinkFact {
  /** The page's top-level field the link is in. */
  field: string;
  /** The address as the link names it. */
  url: string;
}

/** What is known about one page when it is checked. */
export interface PageFacts {
  subject: ProblemSubject;
  answer: SeoAnswer;
  /** The canonical the answer names is the page's own address ({@link canonicalIsOwn}). */
  canonicalIsOwn: boolean;
  /**
   * The person confirmed the page first appeared on another site, so a
   * canonical naming that site is meant, not a mistake.
   */
  canonicalConfirmed: boolean;
  shareImage: readonly ShareImageProblem[];
  structuredData: readonly StructuredDataProblem[];
  images: readonly ImageFact[];
  brokenLinks: readonly LinkFact[];
  /** The site's languages left out of the page's language links. */
  languageCodes: readonly LanguageCodeProblem[];
  /**
   * The robots.txt rule that keeps search engines from the page, where one
   * does: its line in the site's own rules, or none for one of Nextly's own.
   */
  robotsBlock?: { line?: number; rule: string };
}

/** The site's languages left out of language links, each said of the whole site. */
function languageCodeProblems(facts: PageFacts): Problem[] {
  // The site's languages are set in its config or in Settings, so the note
  // names both rather than guessing which this site uses.
  return facts.languageCodes.map(problem => ({
    kind: "languageCode",
    subject: WHOLE_SITE,
    what: problem.message,
    action: COPY_NOTE,
    fix: {
      place: "developer",
      note: `Give the language "${problem.language}" a code search engines accept, such as "de" or "pt-BR", where the site's languages are set: localization in nextly.config.ts, or Settings.`,
    },
  }));
}

/** What a developer is asked for, for a value only code sets. */
const CODE_NOTE = (page: ProblemSubject, what: string) =>
  `${page.detail ?? page.label}: ${what} is set by the page's route code. Change it there.`;

/** The action that copies a note for a developer. */
const COPY_NOTE = "Copy a note for a developer";

/**
 * Where a title or description is fixed: on the page's SEO tab, where a
 * value typed wins over every level below it, unless the value comes from
 * the route's code, which a person cannot override there.
 */
function textFix(
  value: Sourced<string> | undefined,
  field: "metaTitle" | "metaDescription",
  page: ProblemSubject
): { action?: string; fix: ProblemFix } {
  if (value?.from === "code") {
    const what = field === "metaTitle" ? "the title" : "the description";
    return {
      action: COPY_NOTE,
      fix: { place: "developer", note: CODE_NOTE(page, what) },
    };
  }
  return { fix: { place: "page", tab: "seo", field } };
}

/** The list's kind and action for each title and description problem. */
const TEXT_KINDS: Record<
  `${TextCheck["value"]}:${TextCheck["problem"]}`,
  { kind: ProblemKind; action: string; what?: string }
> = {
  "title:missing": {
    kind: "noTitle",
    action: "Add a title",
    what: "No title from any level",
  },
  "title:long": { kind: "longTitle", action: "Shorten the title" },
  "description:missing": {
    kind: "noDescription",
    action: "Add a description",
    what: "No description from any level",
  },
  "description:long": {
    kind: "longDescription",
    action: "Shorten the description",
  },
};

/**
 * The problems with the page's title and description, as the shared check
 * finds them, each fixed where its value is set.
 */
function textProblems(facts: PageFacts): Problem[] {
  const { subject } = facts;
  return textChecks(facts.answer).map(check => {
    const field = check.value === "title" ? "metaTitle" : "metaDescription";
    const { action, fix } = textFix(check.sourced, field, subject);
    const words = TEXT_KINDS[`${check.value}:${check.problem}`];
    return {
      kind: words.kind,
      subject,
      // A long value is a warning, with its width beside what Google shows
      // and its characters as a hint: it is saved and served as it is, and
      // Google cuts it to fit.
      what:
        words.what ??
        (check.fit === undefined
          ? ""
          : `${widthText(check.fit)} · ${charactersText(check.fit)}`),
      // A long value only code sets is a note for a developer.
      action:
        check.problem === "long" ? (action ?? words.action) : words.action,
      fix,
    };
  });
}

/**
 * A published page whose date to drop from search has passed: it is served
 * hidden now, which a person who set the date long ago may not expect.
 */
function dropDateProblem(facts: PageFacts): Problem[] {
  const after = facts.answer.display?.unavailableAfter;
  if (after?.passed !== true) return [];
  return [
    {
      kind: "dropDatePassed",
      subject: facts.subject,
      // The moment as stored, in UTC, the zone the SEO tab sets it in.
      what: `Dropped from search after ${after.value.slice(0, 16).replace("T", " ")} UTC`,
      action: "Remove the date",
      fix: { place: "page", tab: "seo", field: "unavailableAfter" },
    },
  ];
}

/**
 * A canonical a person typed that names an address other than the page's
 * own, which tells search engines to list that one instead. One the person
 * confirmed, saying the page first appeared elsewhere, is meant: no problem.
 */
function canonicalProblem(facts: PageFacts): Problem[] {
  const canonical = facts.answer.canonical;
  if (
    canonical?.from !== "page" ||
    facts.canonicalIsOwn ||
    facts.canonicalConfirmed
  ) {
    return [];
  }
  return [
    {
      kind: "canonical",
      subject: facts.subject,
      what: `Points search engines to ${canonical.value}`,
      action: "Change the official address",
      fix: { place: "page", tab: "seo", field: "canonical" },
    },
  ];
}

/**
 * A page the sitemap lists that robots.txt asks search engines not to read:
 * it is listed and blocked at once, so what was set for it never reaches
 * search. Fixed on the settings tab that holds the site's own rules.
 */
function robotsBlockedProblem(facts: PageFacts): Problem[] {
  const block = facts.robotsBlock;
  // A page whose canonical names another address is left out of the
  // sitemap, by the rule `canonicalIsOwn` decides, so it is no conflict.
  if (block === undefined || !facts.canonicalIsOwn) return [];
  const by =
    block.line === undefined
      ? "Nextly's own robots.txt rule"
      : `Line ${block.line} of your own robots.txt rules`;
  return [
    {
      kind: "robotsBlocked",
      subject: facts.subject,
      what: `${by} keeps crawlers away: ${block.rule}`,
      action: "Change your own rules",
      fix: { place: "settings", tab: "crawlers" },
    },
  ];
}

/** The page's share image: none at all, or one networks show badly. */
function shareImageProblems(facts: PageFacts): Problem[] {
  const { subject } = facts;
  if (facts.answer.image === undefined) {
    return [
      {
        kind: "shareImage",
        subject,
        what: "No share image from any level, so networks show the link without a picture",
        action: "Add a share image",
        fix: { place: "page", tab: "seo", field: "ogImage" },
      },
    ];
  }
  return facts.shareImage.map(problem => {
    const base = {
      kind: "shareImage" as const,
      subject,
      what: problem.message,
    };
    if (problem.fix === "route") {
      return {
        ...base,
        action: COPY_NOTE,
        fix: {
          place: "developer" as const,
          note: CODE_NOTE(subject, "the share image"),
        },
      };
    }
    // The site's address is missing, which every page shares: said once,
    // of the whole site.
    if (problem.fix === "settings") {
      return {
        ...base,
        subject: WHOLE_SITE,
        action: "Set the address",
        fix: { place: "settings" as const, tab: "general" as const },
      };
    }
    return {
      ...base,
      action: "Make a share image",
      fix: { place: "page" as const, tab: "seo" as const, field: "ogImage" },
    };
  });
}

/**
 * What a person does to set one of the entry's own dates: publish the page
 * for the date it was first published, save it for any other.
 */
const saveAction = (field: string | undefined): string =>
  field === "firstPublishedAt" ? "Publish the page" : "Save the page";

/** What keeps the page's structured data out, fixed where each detail is kept. */
function structuredDataProblems(facts: PageFacts): Problem[] {
  const { subject } = facts;
  return facts.structuredData.map(problem => {
    const base = {
      kind: "structuredData" as const,
      subject,
      what: problem.message,
    };
    const label =
      problem.detail === "title"
        ? "title"
        : problem.detail === "siteAddress"
          ? "site's address"
          : DETAIL_LABELS[problem.detail];
    switch (problem.fix) {
      case "content":
        return {
          ...base,
          action: `Add the ${label}`,
          fix: {
            place: "page" as const,
            tab: "content" as const,
            ...(problem.field === undefined ? {} : { field: problem.field }),
          },
        };
      // A detail's field is mapped in the plugin's options until the
      // settings offer it.
      case "mapping":
        return {
          ...base,
          action: COPY_NOTE,
          fix: {
            place: "developer" as const,
            note: `${subject.detail ?? subject.label}: no field of ${subject.type ?? "this type"} holds the ${label}. Map one in seoPlugin({ structuredData: { types: { ${subject.type ?? "<type>"}: { details } } } }).`,
          },
        };
      case "settings":
        return {
          ...base,
          subject: WHOLE_SITE,
          action: "Set the address",
          fix: { place: "settings" as const, tab: "general" as const },
        };
      case "route":
        return {
          ...base,
          action: COPY_NOTE,
          fix: {
            place: "developer" as const,
            note: `${subject.detail ?? subject.label}: the route reads the ${label} without the entry it names. Read the page with a depth of at least 1.`,
          },
        };
      case "field":
        return {
          ...base,
          action: COPY_NOTE,
          fix: {
            place: "developer" as const,
            note: `${subject.detail ?? subject.label}: visitors can't read the page's ${problem.field ?? label} field, which holds the ${label}: its read rule refuses them, or it is hidden. Change that, or map another field.`,
          },
        };
      case "access":
        return {
          ...base,
          action: COPY_NOTE,
          fix: {
            place: "developer" as const,
            note: `${subject.detail ?? subject.label}: visitors can't read the entry its ${label} links to. Publish that entry, or let the Public role read its collection.`,
          },
        };
      case "retry":
        return {
          ...base,
          action: COPY_NOTE,
          fix: {
            place: "developer" as const,
            note: `${subject.detail ?? subject.label}: the entry its ${label} links to could not be read. Check again; if this stays, the server's log says what failed.`,
          },
        };
      // One of the entry's own dates, which Nextly sets when the page is
      // saved or first published: the page is where that is done.
      case "save":
        return {
          ...base,
          action: saveAction(problem.field),
          fix: { place: "page" as const, tab: "content" as const },
        };
    }
  });
}

/**
 * Whether an image has alt text, or is marked decorative, where an empty
 * one is right. Text that is blank is no alt text: nothing in an editor
 * tells a forgotten one from a deliberate one, so only the decorative mark
 * says an image needs none.
 */
function described(image: ImageFact): boolean {
  if (image.decorative === true) return true;
  return typeof image.alt === "string" && image.alt.trim() !== "";
}

/** `n image(s): a, b`, as the list names a group of images. */
function imageList(names: readonly string[]): string {
  return `${names.length} ${names.length === 1 ? "image" : "images"}: ${names.join(", ")}`;
}

/**
 * The page's images with no alt text: one problem for those in each field
 * of its content, and one for those kept in the media library, where their
 * alt text is set once for every page that shows them.
 */
function imageAltProblems(facts: PageFacts): Problem[] {
  const groups = new Map<string, { names: string[]; fix: ProblemFix }>();
  for (const image of facts.images) {
    if (described(image)) continue;
    const key = image.media ? "\u0000media" : image.field;
    const group = groups.get(key) ?? {
      names: [],
      fix: image.media
        ? { place: "media" }
        : { place: "page", tab: "content", field: image.field },
    };
    if (!group.names.includes(image.name)) group.names.push(image.name);
    groups.set(key, group);
  }
  return [...groups.values()].map(group => ({
    kind: "imageAlt",
    subject: facts.subject,
    what: imageList(group.names),
    action: "Add alt text",
    fix: group.fix,
  }));
}

/** Each link in the page's content to an address on the site that no page holds. */
function brokenLinkProblems(facts: PageFacts): Problem[] {
  return facts.brokenLinks.map(link => ({
    kind: "brokenLink",
    subject: facts.subject,
    what: `Links to ${link.url}, which is not found`,
    action: "Edit the link",
    fix: { place: "page", tab: "content", field: link.field },
  }));
}

/**
 * Every problem `facts` show. A page kept out of search on purpose (its own
 * setting, or its whole type hidden) is checked only for what its visitors
 * meet, a link that leads nowhere and an image with no alt text: how it
 * would show in search or when shared is not a problem it has.
 */
export function pageProblems(facts: PageFacts): Problem[] {
  if (!facts.answer.robots.value.index) {
    return [
      ...dropDateProblem(facts),
      ...brokenLinkProblems(facts),
      ...imageAltProblems(facts),
    ];
  }
  return [
    ...robotsBlockedProblem(facts),
    ...textProblems(facts),
    ...canonicalProblem(facts),
    ...brokenLinkProblems(facts),
    ...shareImageProblems(facts),
    ...imageAltProblems(facts),
    ...structuredDataProblems(facts),
    ...languageCodeProblems(facts),
  ];
}

/**
 * Whether the canonical the answer names is the page's own address as its
 * language serves it (`served`), on its language's own domain where it has
 * one, else on `origin`. Decided by the rule the sitemap lists pages by, so
 * a page the sitemap leaves out for naming another address is the page
 * this reports. Read as listed, so a page hidden from search is judged too.
 */
export function canonicalIsOwn(
  answer: SeoAnswer,
  origin: string,
  served: string | undefined
): boolean {
  const listed: SeoAnswer = {
    ...answer,
    robots: { value: { index: true, follow: true }, from: "site" },
  };
  const standing = standingOf(listed, origin, served);
  return standing !== null && standing !== "lost";
}
