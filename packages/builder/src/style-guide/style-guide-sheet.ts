/**
 * The style guide's own rules inside its frame: the site's ground and ink
 * (the variables the canvas's page surface reads, under the site's prefix),
 * the sections and their rows laid out as the agreed design draws them, and
 * each item outlined in the editor's accent under the pointer and the
 * keyboard, as the sample's current tile is.
 *
 * The guide sets no face of its own on the page: its names and the samples
 * inherit the site's, as the agreed design draws them and as a block on the
 * canvas inherits it; only the section headings are in the system's face.
 *
 * @module style-guide/style-guide-sheet
 */

import {
  resolveTokenPrefix,
  tokenCustomProperty,
} from "@nextlyhq/blocks-engine";

export function styleGuideSheet(tokenPrefix: string | undefined): string {
  const { prefix } = resolveTokenPrefix(tokenPrefix);
  const ground = `var(${tokenCustomProperty("color.background", prefix)}, Canvas)`;
  const ink = `var(${tokenCustomProperty("color.text", prefix)}, CanvasText)`;
  const muted = `color-mix(in srgb, ${ink} 62%, ${ground})`;
  const line = `color-mix(in srgb, ${ink} 14%, ${ground})`;
  const bar = `var(${tokenCustomProperty("color.primary", prefix)}, ${muted})`;
  return `
html, body { margin: 0; background: ${ground}; }
.nx-guide { padding: 8px 28px 40px; background: ${ground}; color: ${ink}; }
.nx-guide__section { padding-top: 22px; }
.nx-guide__section > h2 {
  margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid ${line};
  font: 600 11px/1 system-ui, sans-serif; letter-spacing: .06em;
  text-transform: uppercase; color: ${muted};
}
.nx-guide__group-head { margin: 16px 0 8px; font-weight: 600; font-size: 12.5px; line-height: 1.2; }
.nx-guide__item {
  display: block; box-sizing: border-box; width: 100%; margin: 0; padding: 0;
  border: 0; border-radius: 8px; background: transparent; color: inherit;
  font: inherit; text-align: left; cursor: pointer;
}
.nx-guide__item:hover, .nx-guide__item:focus-visible {
  outline: 2px solid var(--nx-sample-accent, Highlight); outline-offset: 1px;
}
.nx-guide__muted { color: ${muted}; font-size: 11.5px; }
.nx-guide__sr {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
}
.nx-guide__value {
  font: 400 10.5px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: ${muted}; overflow-wrap: anywhere;
}
.nx-guide__colours {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
  gap: 10px;
}
.nx-guide__colour { display: flex; flex-direction: column; }
/* Edged inside in the guide's line, as the name box below it is: a white or
   very light colour still shows its bounds on a light ground, and the line,
   mixed from the site's ink and ground, stays visible on a dark one. The
   edge is an outline 1px inside, not an inset shadow: the colour cells fill
   the swatch and would paint over a shadow, while an outline is drawn above
   them and is not cut by the swatch's overflow. */
.nx-guide__swatch {
  display: grid; grid-template-columns: 1fr 1fr; height: 44px;
  border-radius: 8px 8px 0 0; overflow: hidden;
  outline: 1px solid ${line}; outline-offset: -1px;
}
.nx-guide__swatch[data-one] { grid-template-columns: 1fr; }
.nx-guide__colour-name {
  display: block; padding: 6px 8px 8px; border: 1px solid ${line};
  border-top: 0; border-radius: 0 0 8px 8px; font-size: 11.5px;
}
.nx-guide__colour-name b { display: block; font-weight: 600; overflow-wrap: anywhere; }
.nx-guide__row {
  display: grid; grid-template-columns: 130px minmax(0, 1fr) auto; gap: 14px;
  align-items: center; padding: 8px 6px; border-bottom: 1px solid ${line};
}
.nx-guide__sample { min-width: 0; overflow: hidden; }
.nx-guide__sample-cell { display: grid; gap: 2px; min-width: 0; }
.nx-guide__note { color: ${muted}; font-size: 11.5px; }
.nx-guide__stretch { position: relative; }
.nx-guide__stretch .nx-guide__stretch-item { position: static; outline: none; }
.nx-guide__stretch-item::after { content: ""; position: absolute; inset: 0; border-radius: 8px; }
.nx-guide__stretch-item:hover::after, .nx-guide__stretch-item:focus-visible::after {
  outline: 2px solid var(--nx-sample-accent, Highlight); outline-offset: 1px;
}
.nx-guide__stretch iframe, .nx-guide__block, .nx-guide__stretch .nx-sample-tile { pointer-events: none; }
/* A sample's frame, as the editor's own sheet sets it: laid out at the
   canvas's width and height, and clipped to the tiles it draws. */
.nx-style-sample__view { overflow: hidden; }
.nx-style-sample__frame {
  display: block; max-width: none; min-height: 5.25rem; border: 0;
  background: transparent;
}
.nx-guide__section > h2:focus { outline: none; }
.nx-guide__card .nx-sample-tile__block { max-height: 140px; }
.nx-guide__devices {
  display: grid; grid-template-columns: 120px repeat(var(--nx-guide-devices, 3), minmax(0, 1fr));
  gap: 10px; align-items: center; padding: 8px 6px; border-bottom: 1px solid ${line};
}
.nx-guide__devices[data-head] {
  font-size: 10.5px; font-weight: 600; text-transform: uppercase;
  letter-spacing: .05em; color: ${muted};
}
.nx-guide__bar-row {
  display: grid; grid-template-columns: 110px minmax(0, 1fr) auto; gap: 12px;
  align-items: center; padding: 5px 6px;
}
.nx-guide__bars { display: flex; min-width: 0; }
.nx-guide__bar { display: block; height: 10px; border-radius: 2px; background: ${bar}; opacity: .55; max-width: 100%; }
.nx-guide__bar[data-grows] { opacity: .25; }
.nx-guide__tiles { display: flex; flex-wrap: wrap; gap: 12px; }
.nx-guide__tile {
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  width: auto; min-width: 90px; padding: 8px; font-size: 11.5px;
}
.nx-guide__shape {
  display: block; width: 64px; height: 44px; box-sizing: border-box;
  border: 2px solid ${bar}; background: color-mix(in srgb, ${ink} 4%, ${ground});
}
.nx-guide__shape[data-shadow] { border: 0; border-radius: 8px; background: ${ground}; }
.nx-guide__style {
  display: grid; grid-template-columns: 110px minmax(0, 1fr); gap: 10px;
  align-items: center; padding: 8px 6px; border-bottom: 1px solid ${line};
}
.nx-guide__style-name { font-size: 12px; font-weight: 500; }
.nx-guide__style-name small { display: block; font-weight: 400; font-size: 10.5px; color: ${muted}; }
.nx-guide .nx-sample-tiles {
  display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr);
  gap: 1px; background: ${line}; border-radius: 6px; overflow: hidden;
}
.nx-guide .nx-sample-tile { min-height: 72px; }
.nx-guide__cards {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px;
}
.nx-guide__card { border: 1px solid ${line}; overflow: hidden; }
.nx-guide__card-name { display: block; padding: 6px 8px; font-size: 11.5px; font-weight: 500; border-top: 1px solid ${line}; }
.nx-guide__empty { color: ${muted}; font-size: 11.5px; padding: 4px 6px; }
`;
}
