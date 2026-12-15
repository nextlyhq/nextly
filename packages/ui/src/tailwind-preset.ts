/**
 * Tailwind CSS preset for @nextlyhq/ui components.
 *
 * Defines the CSS custom property contract that all UI components expect.
 * Consumers must provide the actual CSS variable values in their stylesheets.
 *
 * Usage (Tailwind v3, ESM):
 *   // tailwind.config.ts
 *   import uiPreset from "@nextlyhq/ui/tailwind-preset";
 *   export default { presets: [uiPreset], ... };
 *
 * Usage (Tailwind v3, CommonJS):
 *   // tailwind.config.js
 *   const { uiPreset } = require("@nextlyhq/ui/tailwind-preset");
 *   module.exports = { presets: [uiPreset], ... };
 *
 * Usage (Tailwind v4 with @config):
 *   Consumers define the equivalent @theme tokens in their CSS.
 *   This file serves as the reference contract.
 *
 * Scope: tokens and the utilities derived from them, and nothing else. The
 * component classes the library writes into its own markup — `.nx-page-shell`,
 * `.nx-bleed`, `.nx-form-section-rows` — are CSS rules rather than token
 * mappings, and they ship in `theme.css` for every consumer alike. Restating
 * one of them here would express a single decision in two places that agree
 * until one of them is edited, and would still leave the others missing; the
 * boundary holds for all of them or it holds for none. `theme.css` is
 * therefore required alongside this preset, not an alternative to it, and
 * `tailwind-preset.test.ts` fails if a component selector reappears here.
 */
/**
 * The numbered shade scale for a color, mixed from its base the same way the v4
 * `@theme` block does, so v3 preset consumers get the same utilities the
 * components emit (`bg-destructive-700`, `bg-primary-500`, `border-primary-300`).
 *
 * Named for the derivation rather than for one caller: the status colors, the
 * primary and the accent all use it, and `@theme` derives all five identically.
 */
const tintScale = (base: string): Record<number, string> => ({
  50: `color-mix(in srgb, var(${base}), white 95%)`,
  100: `color-mix(in srgb, var(${base}), white 90%)`,
  200: `color-mix(in srgb, var(${base}), white 70%)`,
  300: `color-mix(in srgb, var(${base}), white 50%)`,
  400: `color-mix(in srgb, var(${base}), white 30%)`,
  500: `var(${base})`,
  600: `color-mix(in srgb, var(${base}), black 10%)`,
  700: `color-mix(in srgb, var(${base}), black 30%)`,
  800: `color-mix(in srgb, var(${base}), black 50%)`,
  900: `color-mix(in srgb, var(${base}), black 70%)`,
  950: `color-mix(in srgb, var(${base}), black 85%)`,
});

/** The shape of {@link uiPreset}: the tokens it maps, each to its CSS custom property. */
type UiPreset = {
  theme: {
    extend: {
      colors: {
        overlay: string;
        "overlay-soft": string;
        "overlay-strong": string;
        border: {
          DEFAULT: string;
          subtle: string;
          strong: string;
        };
        input: string;
        "control-border": string;
        ring: string;
        background: string;
        foreground: string;
        primary: {
          DEFAULT: string;
          /** The primary button's hover fill. */
          hover: string;
          foreground: string;
        };
        secondary: {
          DEFAULT: string;
          foreground: string;
        };
        destructive: {
          DEFAULT: string;
          solid: string;
          hover: string;
          foreground: string;
        };
        success: {
          DEFAULT: string;
          solid: string;
          foreground: string;
          surface: string;
          border: string;
          text: string;
        };
        warning: {
          DEFAULT: string;
          foreground: string;
          solid: string;
          surface: string;
          border: string;
          text: string;
        };
        danger: {
          surface: string;
          border: string;
          text: string;
          solid: string;
        };
        info: {
          surface: string;
          border: string;
          text: string;
          solid: string;
        };
        environment: {
          local: string;
          "local-surface": string;
          "local-border": string;
          "local-rule": string;
          staging: string;
          "staging-surface": string;
          "staging-border": string;
          "staging-rule": string;
        };
        held: {
          solid: string;
          foreground: string;
        };
        muted: {
          DEFAULT: string;
          foreground: string;
        };
        accent: {
          DEFAULT: string;
          foreground: string;
        };
        highlight: {
          DEFAULT: string;
          foreground: string;
        };
        code: {
          bg: string;
          fg: string;
          comment: string;
          keyword: string;
          string: string;
          number: string;
          function: string;
          operator: string;
          punctuation: string;
          variable: string;
          tag: string;
          deleted: string;
          inserted: string;
        };
        sidebar: {
          DEFAULT: string;
          background: string;
          foreground: string;
          primary: string;
          "primary-foreground": string;
          accent: string;
          "accent-background": string;
          "accent-foreground": string;
          border: string;
          ring: string;
        };
        popover: {
          DEFAULT: string;
          foreground: string;
        };
        card: {
          DEFAULT: string;
          foreground: string;
        };
      };
      borderRadius: {
        lg: string;
        md: string;
        sm: string;
      };
      keyframes: {
        "accordion-down": {
          from: {
            height: string;
          };
          to: {
            height: string;
          };
        };
        "accordion-up": {
          from: {
            height: string;
          };
          to: {
            height: string;
          };
        };
      };
      animation: {
        "accordion-down": string;
        "accordion-up": string;
      };
    };
  };
};

/** @experimental */
const uiPreset: UiPreset = {
  theme: {
    extend: {
      colors: {
        // The modal scrim. Mapped here as well as in the v4 `@theme` block,
        // because this preset is the documented Tailwind v3 path and reads
        // none of that: without these two, `bg-overlay` generates no rule at
        // all and every backdrop is transparent rather than merely unthemed.
        overlay: "var(--nx-overlay)",
        "overlay-soft": "var(--nx-overlay-soft)",
        "overlay-strong": "var(--nx-overlay-strong)",
        border: {
          DEFAULT: "var(--nx-border)",
          subtle: "var(--nx-border-subtle)",
          strong: "var(--nx-border-strong)",
        },
        input: "var(--nx-input)",
        // The boundary of a control that draws no fill of its own -- an
        // unchecked checkbox, radio or switch. Separate from `input` because
        // that one is the field border weight, which sits below the 3:1
        // non-text minimum by design.
        "control-border": "var(--nx-control-border)",
        ring: "var(--nx-ring)",
        background: "var(--nx-background)",
        foreground: "var(--nx-foreground)",
        primary: {
          DEFAULT: "var(--nx-primary)",
          foreground: "var(--nx-primary-foreground)",
          // The primary button's hover, set beside the fill in the theme and
          // with a brand's fill by the branding stylesheet.
          hover: "var(--nx-primary-hover)",
          ...tintScale("--nx-primary"),
        },
        secondary: {
          DEFAULT: "var(--nx-secondary)",
          foreground: "var(--nx-secondary-foreground)",
        },
        destructive: {
          DEFAULT: "var(--nx-destructive)",
          // Saturated fill for solid buttons, distinct from the text-tuned base.
          solid: "var(--nx-destructive-solid)",
          // The solid button's hover, set per mode in the theme so its label
          // keeps 4.5:1 with room to spare. Named, so no caller reaches for a
          // shade.
          hover: "var(--nx-destructive-hover)",
          foreground: "var(--nx-destructive-foreground)",
          ...tintScale("--nx-destructive"),
        },
        success: {
          DEFAULT: "var(--nx-success)",
          solid: "var(--nx-success-solid)",
          foreground: "var(--nx-success-foreground)",
          surface: "var(--nx-success-surface)",
          border: "var(--nx-success-border)",
          text: "var(--nx-success-text)",
          ...tintScale("--nx-success"),
        },
        warning: {
          DEFAULT: "var(--nx-warning)",
          foreground: "var(--nx-warning-foreground)",
          solid: "var(--nx-warning-solid)",
          surface: "var(--nx-warning-surface)",
          border: "var(--nx-warning-border)",
          text: "var(--nx-warning-text)",
          ...tintScale("--nx-warning"),
        },
        // Status tokens with no base colour of their own: `danger` is a
        // status, kept apart from `destructive`, the colour of an action.
        danger: {
          surface: "var(--nx-danger-surface)",
          border: "var(--nx-danger-border)",
          text: "var(--nx-danger-text)",
          solid: "var(--nx-danger-solid)",
        },
        info: {
          surface: "var(--nx-info-surface)",
          border: "var(--nx-info-border)",
          text: "var(--nx-info-text)",
          solid: "var(--nx-info-solid)",
        },
        // The environment mark the admin shows on a site that is not
        // production, and the held banner's solid and its text, so the v3
        // preset generates the same utilities the v4 theme block declares.
        environment: {
          local: "var(--nx-environment-local)",
          "local-surface": "var(--nx-environment-local-surface)",
          "local-border": "var(--nx-environment-local-border)",
          "local-rule": "var(--nx-environment-local-rule)",
          staging: "var(--nx-environment-staging)",
          "staging-surface": "var(--nx-environment-staging-surface)",
          "staging-border": "var(--nx-environment-staging-border)",
          "staging-rule": "var(--nx-environment-staging-rule)",
        },
        held: {
          solid: "var(--nx-held-solid)",
          foreground: "var(--nx-held-foreground)",
        },
        muted: {
          DEFAULT: "var(--nx-muted)",
          foreground: "var(--nx-muted-foreground)",
        },
        accent: {
          DEFAULT: "var(--nx-accent)",
          foreground: "var(--nx-accent-foreground)",
          ...tintScale("--nx-accent"),
        },
        // The editor's highlight mark, and the syntax colors, so authored
        // content and code blocks theme like everything else.
        highlight: {
          DEFAULT: "var(--nx-highlight)",
          foreground: "var(--nx-highlight-foreground)",
        },
        code: {
          bg: "var(--nx-code-bg)",
          fg: "var(--nx-code-fg)",
          comment: "var(--nx-code-comment)",
          keyword: "var(--nx-code-keyword)",
          string: "var(--nx-code-string)",
          number: "var(--nx-code-number)",
          function: "var(--nx-code-function)",
          operator: "var(--nx-code-operator)",
          punctuation: "var(--nx-code-punctuation)",
          variable: "var(--nx-code-variable)",
          tag: "var(--nx-code-tag)",
          deleted: "var(--nx-code-deleted)",
          inserted: "var(--nx-code-inserted)",
        },
        // `sidebar` and `sidebar-background` are the same value under two
        // names, and `sidebar-accent` and `sidebar-accent-background` likewise.
        // Both pairs exist in the v4 block and both spellings are in use, so
        // dropping either here would leave a live utility generating nothing.
        sidebar: {
          DEFAULT: "var(--nx-sidebar-background)",
          background: "var(--nx-sidebar-background)",
          foreground: "var(--nx-sidebar-foreground)",
          primary: "var(--nx-sidebar-primary)",
          "primary-foreground": "var(--nx-sidebar-primary-foreground)",
          accent: "var(--nx-sidebar-accent)",
          "accent-background": "var(--nx-sidebar-accent)",
          "accent-foreground": "var(--nx-sidebar-accent-foreground)",
          border: "var(--nx-sidebar-border)",
          ring: "var(--nx-sidebar-ring)",
        },
        popover: {
          DEFAULT: "var(--nx-popover)",
          foreground: "var(--nx-popover-foreground)",
        },
        card: {
          DEFAULT: "var(--nx-card)",
          foreground: "var(--nx-card-foreground)",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.3s cubic-bezier(0.87, 0, 0.13, 1)",
        "accordion-up": "accordion-up 0.3s cubic-bezier(0.87, 0, 0.13, 1)",
      },
    },
  },
};

// Exported both ways on purpose. CommonJS cannot represent a default-only
// module without `module.exports =`, which makes the emitted declarations
// disagree with the runtime shape (attw's FalseExportDefault); a named export
// alongside it keeps `require()` and `import` consistent and typed.
export { uiPreset };
export default uiPreset;
