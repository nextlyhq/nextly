/**
 * A floating header over a hero, as a saved section's blocks: a rounded
 * white bar that floats over the top of the page, holding a logo, a Menu,
 * and cart, notifications and profile icons. Built from core blocks and
 * their existing settings only:
 *
 * - the outer Box is Absolute, 16px from the window's top and sides, over
 *   whatever the page draws first (its hero);
 * - the bar inside it is white, rounded, and cuts off what overflows it
 *   ("Cut off"), so a dropdown drawn inside it would be clipped;
 * - the Menu folds into "☰" at the site's tablet size and below, as by
 *   default.
 *
 * Shared by the browser tests that draw it through the published renderer
 * in three engines, and the one that places it in a site header from the
 * builder's Saved sections.
 *
 * @module e2e/fixtures/floating-header/floating-header
 */

/** One link of the Menu, by address or by a picked page. */
export interface FloatingHeaderLink {
  readonly id: string;
  readonly label?: string;
  readonly href?: string;
  readonly entryCollection?: string;
  readonly entryId?: string;
  readonly children?: readonly FloatingHeaderLink[];
}

const sides = (block: string, inline: string = block) => ({
  blockStart: block,
  blockEnd: block,
  inlineStart: inline,
  inlineEnd: inline,
});

const styled = (base: Record<string, unknown>) => ({ base: { base } });

/** An icon linking to a page, named for a screen reader. */
function iconLink(id: string, icon: string, label: string, href: string) {
  return {
    id,
    type: "core/icon",
    version: 1,
    props: { icon: `lucide:${icon}`, label, href },
    styles: styled({ fontSize: "22px", color: "#111827" }),
  };
}

/** The bar's text colour: dark on its white, in light and dark mode. */
export const BAR_TEXT = "#111827";

/** The bar's background. */
export const BAR_BACKGROUND = "#ffffff";

/** The blocks of the floating header, its Menu holding `links`. */
export function floatingHeaderNodes(
  links: readonly FloatingHeaderLink[]
): object[] {
  return [
    {
      id: "floating-header",
      type: "core/box",
      version: 1,
      props: { as: "div", contained: false },
      styles: styled({
        position: {
          type: "absolute",
          inset: { blockStart: "16px", inlineStart: "16px", inlineEnd: "16px" },
          zIndex: 10,
        },
      }),
      slots: {
        children: [
          {
            id: "floating-header-bar",
            type: "core/box",
            version: 1,
            props: { as: "div", contained: false },
            styles: styled({
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "16px",
              padding: sides("10px", "20px"),
              backgroundColor: BAR_BACKGROUND,
              color: BAR_TEXT,
              borderRadius: "20px",
              overflow: "hidden",
            }),
            slots: {
              children: [
                {
                  id: "floating-header-logo",
                  type: "core/image",
                  version: 1,
                  props: {
                    src: "/nextly-logo.svg",
                    alt: "Riverside Machines",
                    loading: "eager",
                  },
                  styles: styled({ width: "112px", height: "32px" }),
                },
                {
                  id: "floating-header-menu",
                  type: "core/menu",
                  version: 1,
                  props: { links },
                },
                {
                  id: "floating-header-icons",
                  type: "core/box",
                  version: 1,
                  props: { as: "div", contained: false },
                  styles: styled({
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: "14px",
                  }),
                  slots: {
                    children: [
                      iconLink(
                        "floating-header-cart",
                        "shopping-cart",
                        "Cart",
                        "/cart"
                      ),
                      iconLink(
                        "floating-header-bell",
                        "bell",
                        "Notifications",
                        "/notifications"
                      ),
                      iconLink(
                        "floating-header-profile",
                        "circle-user",
                        "Profile",
                        "/account"
                      ),
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    },
  ];
}

/**
 * A full-width hero for the page under the header: a picture-like fill,
 * light at its top left and dark under the bar's right end, so the bar and
 * its open parts are checked over both.
 */
export function heroNodes(heading: string): object[] {
  return [
    {
      id: "hero",
      type: "core/section",
      version: 1,
      props: { as: "section", contained: true },
      styles: styled({
        minHeight: "560px",
        padding: sides("160px", "24px"),
        backgroundGradient:
          "linear-gradient(115deg, #f1f5f9 0%, #94a3b8 30%, #0f2a3d 60%, #031018 100%)",
        color: "#ffffff",
      }),
      slots: {
        children: [
          {
            id: "hero-heading",
            type: "core/heading",
            version: 1,
            props: { text: heading, level: "h1" },
          },
        ],
      },
    },
  ];
}
