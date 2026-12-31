/**
 * Words in a colour, as a page draws them in each block that draws an
 * author's words: one of the site's as a `var()` of the variable the words
 * name, written under the prefix the page's own sheet writes its variables
 * under, and any other as it is stored.
 */
import type {
  AnyBlockDefinition,
  BlockDocument,
  SiteSheetInput,
} from "@nextlyhq/blocks-engine";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks";
import { type BlockHostPolicy, defineBlock } from "./context";
import { PageRenderer } from "./page-renderer";
import { createBlockResolver } from "./resolver";
import { RichText, RichTextParagraphContent } from "./rich-text";

const wordsIn = (style: string) => ({
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [{ type: "text", text: "word", format: 0, style }],
      },
    ],
  },
});

const WORDS = wordsIn(
  "color: site-color(color.brand);background-color: site-color(sun);"
);

const document = (...nodes: unknown[]): BlockDocument =>
  ({ formatVersion: 1, kind: "page", nodes }) as BlockDocument;

/** A Text, a Heading and a Rich text, each holding the words given. */
const everyWordBlock = (words: unknown): BlockDocument =>
  document(
    { id: "t", type: "core/text", version: 2, props: { text: words } },
    {
      id: "h",
      type: "core/heading",
      version: 1,
      props: { text: words, level: "h2" },
    },
    { id: "r", type: "core/rich-text", version: 1, props: { content: words } }
  );

function page(
  siteStyles: SiteSheetInput | false,
  extra: {
    hostPolicy?: BlockHostPolicy;
    styleContext?: { tokenPrefix: string };
    words?: unknown;
  } = {}
): string {
  const { styleContext, words = WORDS, ...rest } = extra;
  return renderToStaticMarkup(
    <PageRenderer
      document={everyWordBlock(words)}
      blocks={createBlockResolver(coreBlocks)}
      siteStyles={siteStyles}
      {...(styleContext === undefined
        ? {}
        : {
            styleContext: {
              breakpoints: { viewport: [], container: [] },
              ...styleContext,
            },
          })}
      {...rest}
    />
  );
}

const SITE = { breakpoints: { viewport: [], container: [] } };

/** What each run of the page is styled with. */
const runs = (html: string): string[] =>
  [...html.matchAll(/<span style="([^"]*)">word<\/span>/g)].map(
    match => match[1] ?? ""
  );

const under = (prefix: string): string =>
  `color:var(${prefix}color-brand);background-color:var(${prefix}sun)`;

describe("words in a site colour on a page", () => {
  it("draw as its variable in a Text, a Heading and a Rich text", () => {
    expect(runs(page(SITE))).toEqual(Array(3).fill(under("--site-")));
  });

  it("read the variables under the prefix the page's sheet writes them", () => {
    const html = page({
      ...SITE,
      tokens: {
        prefix: "--acme-",
        tokens: [
          { name: "color.brand", kind: "color", values: { light: "#123456" } },
        ],
      },
    });
    expect(runs(html)).toEqual(Array(3).fill(under("--acme-")));
    expect(html).toContain("--acme-color-brand:");
  });

  it("read them under the route's prefix where the site states none", () => {
    const html = page(false, { styleContext: { tokenPrefix: "--route-" } });
    expect(runs(html)).toEqual(Array(3).fill(under("--route-")));
  });

  it("reach a block beside the host's own policy, which is kept", () => {
    const told = (policy: BlockHostPolicy | undefined, prefix?: string) => {
      let seen: BlockHostPolicy | undefined;
      const probe = defineBlock<Record<string, never>>({
        name: "test/probe",
        version: 1,
        description: "Records the policy it is handed.",
        example: { props: {} },
        defaultProps: {},
        render: ({ hostPolicy }) => {
          seen = hostPolicy;
          return <p>probe</p>;
        },
      }) as AnyBlockDefinition;
      renderToStaticMarkup(
        <PageRenderer
          document={document({
            id: "p",
            type: "test/probe",
            version: 1,
            props: {},
          })}
          blocks={createBlockResolver([probe])}
          siteStyles={
            prefix === undefined ? SITE : { ...SITE, tokenPrefix: prefix }
          }
          {...(policy === undefined ? {} : { hostPolicy: policy })}
        />
      );
      return seen;
    };
    const policy = { trustedFrameOrigins: ["https://player.example.com"] };
    expect(told(policy, "--acme-")).toEqual({
      ...policy,
      tokenPrefix: "--acme-",
    });
    // With no prefix of the site's own, a block is handed what it always was.
    expect(told(policy)).toBe(policy);
    expect(told(undefined)).toBeUndefined();
  });
});

describe("words in a colour that is not the site's", () => {
  it("draw in it in a Text, a Heading and a Rich text", () => {
    const words = wordsIn("color: #ff0000;background-color: #ffee0080;");
    expect(runs(page(SITE, { words }))).toEqual(
      Array(3).fill("color:#ff0000;background-color:#ffee0080")
    );
  });

  it.each([
    "url(https://example.test/x)",
    "var(--site-color-brand)",
    "expression(alert(1))",
    "no-such-colour",
  ])("draw as plain words in all three where it is %s", value => {
    const html = page(SITE, { words: wordsIn(`color: ${value};`) });
    // Straight inside each block's own element, with nothing around them.
    expect(html.match(/<(?:p|h2)[^>]*>word</g)).toHaveLength(3);
  });

  it("bring no other property of the style into a Text or a Heading", () => {
    const words = wordsIn("color: #ff0000;font-size: 40px;position: fixed;");
    const [inText, inHeading, inRichText] = runs(page(SITE, { words }));
    expect([inText, inHeading]).toEqual(["color:#ff0000", "color:#ff0000"]);
    // A Rich text's words may have a size; nothing lets one leave its place.
    expect(inRichText).toBe("color:#ff0000;font-size:40px");
  });
});

describe("rich text drawn outside a page", () => {
  it("uses the engine's prefix, or the one its caller states", () => {
    expect(renderToStaticMarkup(<RichText value={WORDS} />)).toContain(
      under("--site-")
    );
    expect(
      renderToStaticMarkup(
        <RichText value={WORDS} hostPolicy={{ tokenPrefix: "--mail-" }} />
      )
    ).toContain(under("--mail-"));
    expect(
      renderToStaticMarkup(
        <RichTextParagraphContent
          value={WORDS}
          hostPolicy={{ tokenPrefix: "--mail-" }}
        />
      )
    ).toContain(under("--mail-"));
  });
});
