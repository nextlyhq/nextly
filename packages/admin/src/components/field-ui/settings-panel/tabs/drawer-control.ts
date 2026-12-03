/**
 * The classes every text box, text area and select in the field settings
 * drawer adds to the shared controls' own: a boundary drawn at 3:1 or more
 * against the drawer in both schemes (`--nx-control-border`, where the shared
 * input border is lighter), as WCAG 1.4.11 asks of a control's edge; and a
 * placeholder at the muted text colour rather than half of it, so it reads at
 * 4.5:1. One list, so the drawer's controls cannot come to differ.
 */
export const DRAWER_CONTROL = "border-control-border placeholder:opacity-100";
