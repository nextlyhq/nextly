/**
 * What a browser's clipboard holds after copying from a word processor or a
 * web page, as `text/html` and `text/plain`: the shapes the inline editor's
 * paste is tested against.
 *
 * Each one carries the same content: a heading, words in bold and in italic,
 * a link, a bulleted list and a numbered list, styled the way its source
 * styles them (fonts, sizes, colours, spacing, alignment, an underline and a
 * highlight), so one set of expectations reads all three.
 *
 * - Google Docs (copied in Chrome): every run is a `<span>` whose look is
 *   inline CSS, bold is `font-weight:700`, the whole copy is wrapped in a
 *   `<b style="font-weight:normal">`, a link's words are an underlined blue
 *   span, and list items hold a `<p>`.
 * - Microsoft Word (copied on Windows): a full HTML document with Word's own
 *   generator tag and styles; lists are NOT `<ul>` or `<ol>` but paragraphs
 *   of class `MsoListParagraph…` carrying `mso-list:l0 level1 lfo1` and a
 *   marker ("·", "1.") in a span Word marks `mso-list:Ignore`.
 * - A web page: semantic tags with inline styles, an image and a table.
 *
 * @module lib/rich-text/paste-fixtures
 */

/** A clipboard's contents by type, as `DataTransfer.getData` answers them. */
export interface ClipboardFixture {
  readonly "text/html": string;
  readonly "text/plain": string;
}

const DOCS_RUN =
  "font-size:11pt;font-family:Georgia,serif;color:#e06666;background-color:transparent;font-variant:normal;vertical-align:baseline;white-space:pre;white-space:pre-wrap;";

/** Copied from Google Docs in Chrome. */
export const GOOGLE_DOCS: ClipboardFixture = {
  "text/html": [
    '<meta charset="utf-8">',
    '<b style="font-weight:normal;" id="docs-internal-guid-6e1c2f6a-7fff-4b1d-2a3e-5c9d0e1f2a3b">',
    '<h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;text-align:center;">',
    `<span style="font-size:20pt;font-family:Arial,sans-serif;color:#1c4587;font-weight:400;font-style:normal;text-decoration:none;${DOCS_RUN}">Privacy policy</span>`,
    "</h1>",
    '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;text-align:justify;">',
    `<span style="${DOCS_RUN}font-weight:700;font-style:normal;text-decoration:none;">Bold words</span>`,
    `<span style="${DOCS_RUN}font-weight:400;font-style:normal;text-decoration:none;">, then </span>`,
    `<span style="${DOCS_RUN}font-weight:400;font-style:italic;text-decoration:none;">italic words</span>`,
    `<span style="${DOCS_RUN}font-weight:400;font-style:normal;text-decoration:underline;">, underlined</span>`,
    `<span style="${DOCS_RUN}font-weight:400;font-style:normal;text-decoration:none;">, and </span>`,
    '<a href="https://example.com/terms" style="text-decoration:none;">',
    '<span style="font-size:11pt;font-family:Arial,sans-serif;color:#1155cc;background-color:transparent;font-weight:400;font-style:normal;text-decoration:underline;-webkit-text-decoration-skip:none;text-decoration-skip-ink:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">a link</span>',
    "</a>",
    `<span style="${DOCS_RUN}font-weight:400;">.</span>`,
    "</p>",
    '<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">',
    '<li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;color:#000000;" aria-level="1">',
    '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">',
    `<span style="${DOCS_RUN}font-weight:400;">First point</span></p></li>`,
    '<li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;color:#000000;" aria-level="1">',
    '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">',
    `<span style="${DOCS_RUN}font-weight:400;">Second point</span></p></li>`,
    "</ul>",
    '<ol style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">',
    '<li dir="ltr" style="list-style-type:decimal;font-size:11pt;" aria-level="1">',
    '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">',
    `<span style="${DOCS_RUN}font-weight:400;">Step one</span></p></li>`,
    "</ol>",
    "</b>",
  ].join(""),
  "text/plain":
    "Privacy policy\nBold words, then italic words, underlined, and a link.\nFirst point\nSecond point\nStep one",
};

/** A Word list paragraph: its marker in Word's own ignored span. */
function wordItem(
  position: "First" | "Middle" | "Last",
  list: number,
  level: number,
  marker: string,
  words: string
): string {
  return [
    `<p class=MsoListParagraphCxSp${position} style='margin-left:${0.5 * level}in;mso-add-space:auto;text-indent:-.25in;mso-list:l${list} level${level} lfo${list + 1}'>`,
    "<![if !supportLists]>",
    "<span style='font-family:Symbol;mso-fareast-font-family:Symbol;mso-bidi-font-family:Symbol'>",
    `<span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span>`,
    "<![endif]>",
    `<span style='font-family:"Times New Roman",serif;color:#2F5496'>${words}</span><o:p></o:p></p>`,
  ].join("");
}

/** Copied from Microsoft Word on Windows. */
export const WORD: ClipboardFixture = {
  "text/html": [
    '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">',
    '<head><meta http-equiv=Content-Type content="text/html; charset=utf-8">',
    '<meta name=ProgId content=Word.Document><meta name=Generator content="Microsoft Word 15">',
    '<style><!-- p.MsoNormal {margin:0in; font-size:11.0pt; font-family:"Calibri",sans-serif;} ',
    "@list l0:level1 {mso-level-number-format:bullet; mso-level-text:\\F0B7;} --></style></head>",
    "<body lang=EN-US style='tab-interval:.5in;word-wrap:break-word'><!--StartFragment-->",
    "<h1 style='text-align:center'><span style='font-size:20.0pt;font-family:\"Calibri Light\",sans-serif;color:#2F5496'>Privacy policy<o:p></o:p></span></h1>",
    "<p class=MsoNormal style='text-align:justify;line-height:150%'>",
    "<b><span style='font-size:14.0pt;color:#C00000'>Bold words</span></b>",
    "<span style='font-size:14.0pt'>, then </span>",
    "<i><span style='font-size:14.0pt;font-family:\"Georgia\",serif'>italic words</span></i>",
    "<u><span style='font-size:14.0pt'>, underlined</span></u>",
    "<span style='font-size:14.0pt'>, and </span>",
    "<a href=\"https://example.com/terms\"><span style='font-size:14.0pt'>a link</span></a>",
    "<span style='font-size:14.0pt'>.<o:p></o:p></span></p>",
    wordItem("First", 0, 1, "·", "First point"),
    wordItem("Middle", 0, 1, "·", "Second point"),
    wordItem("Last", 0, 2, "o", "A point under it"),
    wordItem("First", 1, 1, "1.", "Step one"),
    "<!--EndFragment--></body></html>",
  ].join(""),
  "text/plain":
    "Privacy policy\nBold words, then italic words, underlined, and a link.\n·\tFirst point\n·\tSecond point\no\tA point under it\n1.\tStep one",
};

/** Copied from a web page. */
export const WEB_PAGE: ClipboardFixture = {
  "text/html": [
    "<meta charset='utf-8'>",
    '<h2 style="font-family: Inter, sans-serif; color: rgb(17, 24, 39); font-size: 32px; margin: 24px 0px; text-align: right;">Privacy policy</h2>',
    '<p style="font-size: 18px; line-height: 1.6; color: rgb(55, 65, 81); padding-inline-start: 80px;">',
    "<strong>Bold words</strong>, then <em>italic words</em>",
    '<u>, underlined</u>, <mark style="background-color: yellow;">highlighted</mark>',
    '<span style="font-family: Courier;"> in another font</span>, and ',
    '<a href="https://example.com/terms" style="color: red; font-weight: 400;">a link</a>.',
    '<img src="https://example.com/photo.jpg" alt="A photo">',
    "</p>",
    '<ul style="list-style: square;"><li style="color: green;">First point</li><li>Second point</li></ul>',
    '<ol start="3"><li>Step one</li></ol>',
    "<table><tbody><tr><td>A cell</td></tr></tbody></table>",
  ].join(""),
  "text/plain":
    "Privacy policy\nBold words, then italic words, underlined, highlighted in another font, and a link.\nFirst point\nSecond point\nStep one\nA cell",
};

/**
 * Copied from Microsoft Word starting inside a nested list: a sub-point,
 * then the top-level points after it.
 */
export const WORD_FROM_NESTED: ClipboardFixture = {
  "text/html": [
    '<html><head><meta name=Generator content="Microsoft Word 15"></head><body><!--StartFragment-->',
    wordItem("Middle", 0, 2, "o", "A point under it"),
    wordItem("Middle", 0, 1, "·", "Second point"),
    wordItem("Last", 0, 1, "·", "Third point"),
    "<!--EndFragment--></body></html>",
  ].join(""),
  "text/plain": "o\tA point under it\n·\tSecond point\n·\tThird point",
};

/** Copied from Microsoft Word: three sibling sub-points of a nested list. */
export const WORD_NESTED_SIBLINGS: ClipboardFixture = {
  "text/html": [
    '<html><head><meta name=Generator content="Microsoft Word 15"></head><body><!--StartFragment-->',
    wordItem("Middle", 0, 2, "o", "First sub-point"),
    wordItem("Middle", 0, 2, "o", "Second sub-point"),
    wordItem("Middle", 0, 2, "o", "Third sub-point"),
    "<!--EndFragment--></body></html>",
  ].join(""),
  "text/plain": "o\tFirst sub-point\no\tSecond sub-point\no\tThird sub-point",
};

/** Copied from Microsoft Word: steps 4 and 5 of a numbered list. */
export const WORD_STEPS_FOUR_AND_FIVE: ClipboardFixture = {
  "text/html": [
    '<html><head><meta name=Generator content="Microsoft Word 15"></head><body><!--StartFragment-->',
    wordItem("Middle", 1, 1, "4.", "Step four"),
    wordItem("Middle", 1, 1, "5.", "Step five"),
    "<!--EndFragment--></body></html>",
  ].join(""),
  "text/plain": "4.\tStep four\n5.\tStep five",
};
