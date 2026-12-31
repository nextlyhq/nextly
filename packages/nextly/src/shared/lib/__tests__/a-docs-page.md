**Design**, in the editor's rail, holds the look your whole site shares: its
colours, its text, its spacing and its saved styles. A change here shows at once
on the canvas and in **Preview**, and reaches the live site when you publish it
(see [Publishing design changes](#publishing-design-changes)).

At the top of the panel are the title, **Design**, and its **⋯** menu (see
[More design actions](#more-design-actions)). Under them are four tabs:
**Colors**, **Text**, **Spacing** and **Styles**. The search box under the tabs
searches all four. While you search, each tab's name shows how many of its rows
match. All of it stays at the top while a tab scrolls, with the heading of the
group you are reading held under it.

Each tab lists its rows in groups. Choose a group's heading to fold it or open
it. The editor remembers which groups you folded, and the tab you left on, the
next time you open Design.

Changes in Design are saved as you make them, as changes waiting to be
published. Each is a step of the editor's history, so **Undo** and **Redo** take
it back and bring it back. If you can't change the site's design, the panel is
read-only. Changing it takes **Site style: Can edit** and your role's
[**Edit the design system**](/docs/page-builder/roles) permission, which the server
checks on every Design change.

**Preview in dark mode**, the ☀/☾ switch in the top bar beside the devices,
shows the canvas and the panel's swatches with the site's dark values. It is
there only while some variable has a dark value. It is a preview only: visitors
see what their own device is set to.

## Colours

The site's colours are listed in groups, such as **Brand** and **Text and
surfaces** on a new site. A row shows the colour's swatch, split in two when its
dark value differs, its name and its **⋯** menu. Choose a row to change the
colour in a popup beside it:

- **Light** and **Dark**, the colour in each mode. A colour with no dark value
  of its own says **Same as light**, with **Add dark value**;
- the colour's code name, with a button that copies it;
- how many places use it, "Used in 4 places" for example, with **Show where** to
  list them;
- **Contrast**, against the site's background and its text, in light and in
  dark.

A row's **⋯** menu holds **Rename**, **Duplicate**, **Move to group…**, **Add
dark value** (or **Remove dark value**) and **Remove**. A built-in colour has no
**Remove**: its **Reset to built-in** puts back a value you changed.

**+ Add color**, at the end of each open group, adds a colour to that group.
**+ Add color** and **+ New group** also stay pinned at the foot of the tab.
Each opens a form beside the panel first: a colour's name and its colour, with
its contrast, or a group's name. The contrast names the pair it checked, such as
**Text on Page background**, with its result in light (☀) and in dark (☾). Point
at it or choose it for the full table, which stays open until you close it.
Nothing is added until the form's own **Add color** or **Add group** (see
[Adding a variable](#adding-a-variable)). A new group joins the end of the tab.
A group's **⋯** menu holds **Rename group** and **Remove group**. Groups and
their order are only how the colours are shown: moving a colour never changes
its code name or the CSS it writes.

Every colour picker in the editor lists the site's colours in the same groups
and order, with **Recent colours**.

### Filters

Above the colours, three filters choose which are listed:

- **All**, every colour;
- **Unused**, the colours nothing on the site uses. While some pages haven't
  been counted yet, it says "Still checking" rather than guess. Where some
  pages can never be counted (see [Removing a variable](#removing-a-variable)),
  it says "Some pages can't be counted, so unused colors can't be listed
  safely." instead;
- **Used on this page**, the colours the page you have open and its components
  use, unsaved changes included.

**Clean up unused…**, under the filters, opens **Clean up unused colors**:
every colour you added that nothing uses, each ticked. **Remove**, which names
how many, takes the ticked ones away in one step. It waits while any colour is
still being checked. A colour that became used
meanwhile is kept, and the dialog says so. Built-in colours are never listed:
they can't be removed. On a site with pages that can never be counted, the
dialog reads those pages for your colours before it lists any, for a few
seconds at most. When they can't all be read in that time, it says "Some pages
can't be counted, so unused colors can't be listed safely." and removes
nothing.

### Show built-in colours

The built-in colours are the ones Nextly, or your site's code, supplies. **Show
built-in colours**, at the end of the Colours tab, is on to start with. Turn it
off to hide the built-in colours nothing uses, from this tab and from every
colour picker. As the setting says, "Hidden colours still work where core blocks
use them": they are still written on every page. A built-in colour that
something uses stays listed, marked **Built-in**.

## Text

The Text tab sets your site's text: the **Body font** and **Headings font**,
**Default text**, **Word styles**, the type sizes and fluid sizes, the font and
weight variables, and **Text styles**. **How text works**, near the top of the tab, opens
[How text works](/docs/page-builder/how-text-works), which explains each of
them. On a new site, H1 to H3 grow with the screen and H4 to H6 stay fixed.

## Spacing

The Spacing tab lists the rest of the site's variables, in groups: **Spacing**,
**Radius**, **Shadows** and **Widths**. Each group ends with its add row: **+ Add
spacing**, **+ Add radius**, **+ Add shadow** or **+ Add width**. A spacing
value's **What it's for** says whether it is for padding, margin, gaps or any of
them. In **Style**, the Padding, Margin and Gap lists offer the values for their
kind first, and **Show all spacing values…** adds the rest.

**Widths** starts with **Content width**, marked **Site default**: the width a
page's content keeps to unless a block sets its own. A new site also starts with
**Reading width**, 720px. Add a width to use it by name, such as "Wide" at
1400px. In **Style**, a block's Width, Max width and Content width lists offer
the site's widths. A block given one is never wider than it, gets narrower on a
smaller screen, and is centred unless you have placed it yourself. Choose one
under **Width** and the block keeps it in **Max width**, as a line under Width
says.

**Other values** ends the tab, for a variable that fits no other group. **+ Add
value** offers a **Size**, a **Number**, a **Duration** or a **Custom value**.
The group is listed once it holds something.

While **Radius** is empty, it also offers **Add the starter spacing and
radius**, the spacing steps and corner sizes a new site starts with. It lists
the values it would add, and any it would leave out because your site has one of
that name. Choose **Add 12 values** (with your count) to add them, or **Cancel**.

How the spacing variables space out a page is in
[Spacing](/docs/page-builder/editor#spacing).

## Adding a variable

Every **+ Add** in the Design panel opens a form beside the panel, with the
fields for what it makes: a type size's **Size** and **Line height**, a shadow's
layers, the font to pick. Nothing is made until you press the form's **Add**
button, or **Enter** in one of its fields. **Cancel**, **Escape** or a click
outside the form leave the list as it was.

- A size keeps the unit you type or paste, such as `45rem`. A bare number takes
  the unit shown beside it.
- Leave **Name** empty and the variable is named by its value, such as "Radius
  12 px" or "Color #1D2B6B". A font goes by its own name, so its form has no
  **Name**.
- A spacing value's form also asks **What it's for**: padding, margin, gaps or
  any of them.
- **Add another** adds it and keeps the form open, empty, for the next one.

The CSS name is made once, as you add it. Renaming a variable later changes
only its label, so the pages that use it keep working.

## Styles

The Styles tab has two sections, **Block styles** and **Shared styles**, each
with a line that says which is which.

### Block styles

"Saved styles for each kind of block." The ⓘ beside the heading says the rest: ★
marks the default, the style a block has until you pick another.

The styles are listed by kind of block, under the block's name, which folds like
any group. A folded kind shows its default style, such as "★ Primary". The
block's own style comes first, then its other styles: the built-in ones a block
or a plugin brings, and the ones you made. Each style is a card drawn as a small
block of its kind, with its name in full. The style a block has until you pick
another is marked with the block's name, such as **★ Default for Button**. At
first it is the block's own style.

Point at a card, or move to it with the keyboard, to see how widely it is used:
"Used on 6 blocks on 2 pages", "Not used" or "Still checking". The block's own
style says "Every button starts from this style", since every other style of
the kind is laid over it.

Choose a card to edit that style in the right panel, with no block selected. The
**State** menu there switches between **Normal**, **Hover**, **Focus** and
**Pressed**. A Button style's menu also has **Disabled**: the look of a Button set
to Disabled, which visitors can't press.

A card's **⋯** menu starts with the same line about its use, then holds what
that style offers. An action that doesn't fit the style stays in the menu,
grayed, with the reason under it:

| Style            | Its ⋯ menu                                                             |
| ---------------- | ---------------------------------------------------------------------- |
| The block's own  | **Edit** and **Set as default**                                        |
| A built-in style | **Edit**, **Set as default**, **Duplicate** and **Hide** (or **Show**) |
| A style you made | **Edit**, **Set as default**, **Rename**, **Duplicate** and **Remove** |

A hidden style is marked **Hidden**. It is no longer offered in the block
panel's styles, and blocks that already wear it keep it. A built-in style can't
be renamed or removed; hide it instead.

Each kind's cards end with a card that makes a new style, such as **New button
style**. It asks for a name and what to **Start from:**: every style that kind
of block has, each drawn as itself, and **Blank**. The default style is chosen
to begin with. The new style takes the chosen style's values as its own, and
**Blank** gives it no values of its own, so the block's base style shows. Choose
**Create style** and the new style opens in the right panel. A style a page still
uses can't be removed, and the editor says where it is used.

In the right panel, **Edit block styles**, under a block's style tiles, opens this
section at that kind of block.

### Shared styles

"Your own styles for any block."

A shared style is made from a block: select it and choose **Save as shared
style…**. Search the list by name, property or value. Each row says how widely
the style is used; choose a row for its details.

Filters above the list choose which are shown: **All**, **Unused** or **Used on
this page**, and beside them **Locked**, which works together with any of the
three. **Unused** and **Locked**, for example, shows the locked styles nothing
uses.

**Remove unused…** lists the shared styles nothing uses, then removes them once
you confirm. While pages are still being counted, the panel says "Still
checking" and offers no removal of every unused style at once. You can still
remove one style from its details: the site counts the pages first, and keeps
the style if a page uses it.

## More design actions

**More design actions**, the **⋯** beside the panel's title, moves the site's
variables in and out:

- **Import variables…** reads one or more variables files in the DTCG format
  (`.json` or `.tokens`). Before anything changes, **Import variables** shows what the files
  hold: **New**, **Updated**, **Different from this site**, with **Keep mine**
  or **Use imported** for each, **Names used twice** and **Skipped**. **Import**
  brings them in and **Cancel** leaves the site as it was. What it brings waits
  to be published like any design change, and one **Undo** takes all of it back.
  Only someone who can change the site's design sees it.
- **Export variables (.json)** saves the variables as one file in the DTCG
  format (DTCG 2025.10). When some variable has a dark value, a second file carries the
  dark mode.
- **Export for Figma** saves one file for each mode, as Figma's variable import
  asks.
- **Copy CSS variables** copies the variables as CSS custom properties, the dark
  values included, ready to paste into your own CSS.

A value other tools can't read is kept in the file for Nextly only. After an
export, **What wasn't exported** lists anything left out.

## Removing a variable

A variable a page, a component, a shared style or a block's default style still
uses can't be removed: change those uses first. Some pages are never fully
counted: a page too large to read in full, or one that keeps its blocks in a
field under a named group. Before removing a variable, the editor reads those
pages for it. If one of them uses the variable, or can't be read in time, the
removal is refused and that page is named, or counted instead when you can't
open it or its title can't be looked up in time. On such a site a variable's
count says so: "Used in at least 9 places. Some pages can't be counted.", or
"No use found in the pages that can be counted"; "Still checking" only while
the pages are still being counted.

## Publishing design changes

A change made in Design (a colour, a font, a text size, a spacing value, a
style) waits to be published. You and everyone editing the site see it on the
canvas and in **Preview**; visitors keep seeing the design as it was last
published, on every page.

While changes wait, **Publish design changes** shows under the panel's title,
and at the top of Settings' **Fonts** tab, with how many there are, such as
**Publish design changes · 3**. Choose it to
see each change with its old and new value, such as "Brand color: #2563EB →
#1D4ED8". From the list you can:

- choose **Discard** beside one change to put it back to the published value;
- choose **Discard all**, then **Discard all** again, to put every change back;
- choose **Publish 3 changes** (with your count) to put them all on the live
  site.

Publishing a page while design changes wait asks **Publish the design changes
too?**, listing them. **Publish them too** publishes them with the
page; **Publish without them** publishes the page alone, and the changes keep
waiting.

If someone else changed, published or discarded one of the same values after
you opened the list, your publish is refused and nothing is published. The message names
the value and who changed it, such as "Brand color was changed by Ana Ruiz
after you opened this list". Open the list again to see the value as it is
now.

Publishing and discarding need the permission to change the site's design.
Someone without it sees the list, without its buttons.

The fluid text range set in the **Text** tab waits too, with the sizes it
remakes. The screen sizes, the CSS variable prefix and dark mode are site
settings rather than design changes: changing them in **Settings** reaches the
live site straight away. So do the order of the Design panel's
lists and whether it shows the built-in colours, which change nothing a page
draws.

A publish is refused when it would leave the live site using something it no
longer has, such as a shared style that still uses a variable the publish
removes; publish the change to the style with it.

While a change to a shared style waits, removing a screen size in
**Settings**, or undoing a removal, is refused until that change is published
or discarded: both change the shared styles too. Settings lists the waiting
changes beside the refusal, with **Publish design changes** and **Discard**,
so you can settle them there and save the screen sizes again.

A site that upgrades keeps the design it had as published, with nothing
waiting.

### Showing waiting changes in Preview

**Preview** shows the waiting design changes through your page route's
`siteStyles` provider. The route tells its `read` whether the render may show
drafts, so pass that on to `loadSiteStyle`. It is true in a preview opened
from the editor (a link minted to show the drafts of what the page embeds),
and on a route set to serve every draft (`draft: true`):

```ts
siteStyles: {
  read: ({ drafts }) => loadSiteStyle({ nextly: reader, draft: drafts }),
  singles: [SITE_STYLE_SLUG],
},
```

A `read` that ignores it shows the published design in Preview too. A visitor
of a public route is never shown waiting changes.

## The CSS variable prefix

Every variable is written as a CSS custom property under the site's prefix,
`--site-` unless you change it. So `color.primary` is `--site-color-primary`,
and your own CSS can use it as `var(--site-color-primary)`.

The prefix is set in **Settings → Site settings → Advanced**, as **CSS variable
prefix**. Type the new prefix and choose **Change prefix**. Before anything
changes, the editor asks, "Change the prefix to --brand-?" (with your prefix),
and says what it leaves behind:

- the canvas and every published page switch to the new names at once;
- your site's own CSS that uses the old names must change too;
- a shadow that uses a colour variable through the old prefix loses that colour
  until you pick it again. The question says how many there are.

**Change prefix** saves it, and **Keep --site-** (with your current prefix)
leaves it as it was. Like everything in **Site settings**, the change applies to
the live site straight away.

A prefix starts with two dashes, uses only lowercase letters, numbers and
dashes, and ends with a dash, like `--brand-`. `--nx-` is kept for the admin's
own styles and `--tw-` is used by Tailwind, so neither can be chosen. If your
site's code sets a prefix, the setting shows it, and a prefix saved here
replaces it.

Only someone allowed to manage the page builder's site settings sees **Site
settings**.

## Related

- [How text works](/docs/page-builder/how-text-works): Default text, type sizes,
  fluid sizes, text styles and fonts
- [Using the editor](/docs/page-builder/editor): the rail, the right panel and
  Settings
- [Custom CSS](/docs/page-builder/custom-css): CSS of your own, which can use
  the site's variables
