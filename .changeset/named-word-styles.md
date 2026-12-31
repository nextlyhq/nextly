---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

The Page Builder has word styles: named looks for a few words, such as "Accent" (a bit bigger, in the brand color) or "Small print" (smaller, gray). A designer makes them in Design › Text, each with a name, a size as a percent of the text around the words, and optionally a color (one of the site's colors or one of its own) and a weight; edits them in their row's popup, orders them, and removes one after a question. The text toolbar, on the canvas and in a Rich text's full editor, offers them as "Word style": None and each style with what it does. Choosing one marks the selected words only, and None takes it off. There is no typed font size for a few words, so marked words grow and shrink with the text around them on a phone as on a desktop.

Words keep a style by its id, which is made from its first name and kept when it is renamed, so a rename or a change to a style's look reaches every word wearing it on every page. The mark is stored in the text node's own state (`"$": { "wordStyle": "accent" }`) and drawn as the class `nx-w-<id>`, the same on the canvas, the published page and the CMS's HTML output (`convertRichTextToHtml`), which lets nothing else in that state through. On a page, a style's rule weighs as a block's own styles do (`.nx-pb-page.nx-pb-page .nx-w-accent`, a new row in the override contract), so custom CSS of that weight overrides it. A word naming a style the site no longer has draws as the text around it. A site color a word style uses can't be removed until the style stops using it: the removal names the word styles. Word styles are kept with the site's variables (`wordStyles` in the site style's `tokens`), so they save, merge and wait for "Publish design changes" with them.

`@nextlyhq/blocks-engine` exports (`@experimental`): `WordStyle`, `wordStylesIssues`, `usableWordStyles`, `wordStylesCss`, `wordStyleValues`, `wordStyleEm`, `wordStyleIdFor`, `renameWordStyle`, `wordStyleOf`, `isWordStyleId`, `wordStyleClassName`, `WORD_STYLE_CLASS_PREFIX`, `WORD_STYLE_STATE_KEY`, `WORD_STYLE_SIZE_RANGE`, `WORD_STYLE_WEIGHTS`, `MAX_WORD_STYLES` and `MAX_WORD_STYLE_NAME_LENGTH`; `SiteTokenSet` gains `wordStyles`. `@nextlyhq/blocks-react` re-exports the `WordStyle` type beside `SiteTokenSet`. The admin's shared inline editor gains `wordStyle(id)` on a session, `wordStyles` on its selection state, and a `wordStyles` attach option that draws marked words with a host's class while they are edited.

Marked words keep their style when they are copied and pasted within the builder (a paste from anywhere else still comes as words alone), in a code block on the published page as on the canvas, and bold marked words draw bolder than the style's weight, or than a custom CSS override of it, the same in the editor as on the page: the editor draws marked words inside an element of their own, as the page does.

While words are edited, the block's toolbar holding the text buttons no longer fades away or lets a click through to the block beneath it when the mouse comes onto it from elsewhere, so a click on Word style, Turn into or any other text button over a small block presses that button.

Known limit: Clear formatting doesn't take a word style off yet.
