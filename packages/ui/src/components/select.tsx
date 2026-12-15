import * as SelectPrimitive from "@radix-ui/react-select";
import { cva, type VariantProps } from "class-variance-authority";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ForwardRefExoticComponent,
  type PropsWithoutRef,
  type ReactNode,
  type RefAttributes,
  type JSX,
} from "react";

import { useIsomorphicLayoutEffect } from "../lib/isomorphic-layout-effect";
import { cn } from "../lib/utils";
import type { VariantsFn } from "../lib/variants";
import { usePortalContainer } from "../providers/portal-provider";

/**
 * Select Component - Design System Specification
 *
 * Dropdown selection component for choosing from a list of options. Built on
 * Radix UI for robust accessibility and portal rendering.
 *
 * Accessibility:
 * - Full keyboard navigation (Arrow keys, Enter, Escape, Type-ahead)
 * - Proper ARIA attributes provided by Radix UI
 * - Screen reader announcements for selected value
 * - Focus management and keyboard shortcuts
 * - Disabled state support
 *
 * Design Specs:
 * - Height: sm=36px, default=40px, lg=44px (matches Input component)
 * - Padding: Horizontal 12px, vertical varies by size
 * - Border radius: `rounded-md` on the trigger, `rounded-lg` on the panel
 * - Border: 1px solid, changes on focus/error
 * - Transition: 150ms (consistent with design system)
 * - Font size: sm/default=14px (text-sm), lg=16px (text-base)
 *
 * Size Variants:
 * - sm: Height 36px - Compact forms and filters, matching a small Button
 * - default: Height 40px (h-10) - Standard forms
 * - lg: Height 44px (h-11) - Prominent selects
 *
 * Features:
 * - Portal rendering via PortalProvider (avoids overflow issues)
 * - CheckIcon indicator for selected items
 * - Keyboard type-ahead search
 * - Grouping support with labels
 * - Placeholder text support
 * - Error state via aria-invalid
 * @public
 */
function Select({
  ...props
}: ComponentProps<typeof SelectPrimitive.Root>): JSX.Element {
  return <SelectPrimitive.Root data-slot="select" {...props} />;
}

/** @experimental */
function SelectGroup({
  ...props
}: ComponentProps<typeof SelectPrimitive.Group>): JSX.Element {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />;
}

/** @public */
function SelectValue({
  ...props
}: ComponentProps<typeof SelectPrimitive.Value>): JSX.Element {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

/** The arms `selectTriggerVariants` is built from. Its type is read from them: {@link VariantsFn}. */
export const SELECT_TRIGGER_VARIANT_MAP = {
  size: {
    // `-md`, matching Button and Input: one height for one size name. A
    // select sitting beside a small button in a filter row is the case that
    // makes a 4px difference visible.
    sm: "h-[var(--nx-control-height-md)] text-sm",
    default: "h-[var(--nx-control-height)] text-sm",
    lg: "h-[var(--nx-control-height-lg)] text-base",
  },
};

/** @experimental */
const selectTriggerVariants: VariantsFn<typeof SELECT_TRIGGER_VARIANT_MAP> =
  cva(
    // hover:border-primary (full strength) keeps the hover boundary more visible
    // than the resting border-input, not a fainter alpha of it.
    "flex w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-sm text-foreground cursor-pointer transition-all duration-150 focus:border-primary! focus-visible:border-primary! focus:outline-none hover:border-primary disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-primary/5 data-[placeholder]:text-muted-foreground aria-[invalid=true]:border-destructive aria-[invalid=true]:focus:border-destructive! [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-4",
    {
      variants: SELECT_TRIGGER_VARIANT_MAP,
      defaultVariants: {
        size: "default",
      },
    }
  );

/** @public */
export interface SelectTriggerProps
  extends ComponentProps<typeof SelectPrimitive.Trigger>,
    VariantProps<typeof selectTriggerVariants> {}

/** @public */
const SelectTrigger: ForwardRefExoticComponent<
  PropsWithoutRef<SelectTriggerProps> &
    RefAttributes<React.ElementRef<typeof SelectPrimitive.Trigger>>
> = forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  SelectTriggerProps
>(({ className, size, children, ...props }, ref) => {
  return (
    <SelectPrimitive.Trigger
      ref={ref}
      data-slot="select-trigger"
      className={cn(selectTriggerVariants({ size, className }))}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="size-4 opacity-50" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
});

SelectTrigger.displayName = "SelectTrigger";

/**
 * What the keyboard can reach by Tab, as the sheet's edge-tab logic counts
 * them: enabled, in the tab order, and no Radix focus guard.
 */
const TABBABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex], [contenteditable="true"]';

/** Whether the keyboard can reach an element by Tab. */
function isTabbable(element: HTMLElement): boolean {
  return (
    element.matches(TABBABLE) &&
    element.tabIndex >= 0 &&
    // `:disabled` also matches a control disabled by its `<fieldset disabled>`,
    // which carries no `disabled` of its own for the selector above to see,
    // and takes no focus.
    !element.matches(":disabled") &&
    // Radix's focus guards sit in the tab order at the page's edges, and are
    // no control.
    !element.hasAttribute("data-radix-focus-guard")
  );
}

/**
 * An open select hides the page around it from assistive technology: Radix's
 * content effect marks every element outside the picker `aria-hidden` while
 * it is mounted, and, unlike its menu, Select has no `modal` prop to turn
 * that off. The page's controls stay in the tab order, so a screen reader is
 * left with a page that is hidden but still keyboard-reachable (axe:
 * `aria-hidden-focus`). A select is a list of choices, not a dialog, so this
 * lifts the picker's own hiding from what a reader must reach: the elements
 * in the tab order and the containers above them. What the page hid before
 * the picker opened stays hidden whatever it holds — decoration an author
 * hid, and the page-hiding a modal dialog drew behind the picker — and so
 * does Radix's `tabindex="-1"` native select beside the trigger that mirrors
 * the value for the form.
 *
 * The picker's hiding is only ever removed, never set: Radix restores what
 * it hid on close (a no-op where this already removed the attribute), and
 * the page returns to its pre-open state.
 */
function unhidePageAroundPicker(
  preOpenHiding: ReadonlyMap<Element, string>
): void {
  const hidden = document.querySelectorAll<HTMLElement>('[aria-hidden="true"]');
  for (const element of hidden) {
    // What the page hid before the picker opened is not the picker's doing,
    // and stays.
    // What the page hid before the picker opened is not the picker's doing,
    // and stays.
    if (preOpenHiding.get(element) === "true") continue;
    const holdsTabOrder =
      isTabbable(element) ||
      Array.from(element.querySelectorAll<HTMLElement>(TABBABLE)).some(
        isTabbable
      );
    if (holdsTabOrder) element.removeAttribute("aria-hidden");
  }
}

/** The list's own props: Radix's, and an optional footer. */
type SelectContentProps = ComponentProps<typeof SelectPrimitive.Content> & {
  /**
   * Items kept in view however long the list is: drawn after the part that
   * scrolls, outside it, on a line of their own. For an item a person must
   * always reach without scrolling, such as a "Custom…" that turns the
   * picker into a field. They are still the list's options: the pointer,
   * the arrow keys, Home and End and a screen reader reach them after the
   * rest. Optional; without it the list is drawn as it always was.
   */
  footer?: ReactNode;
};

/** @public */
function SelectContent({
  className,
  children,
  position = "popper",
  footer,
  ref,
  ...props
}: SelectContentProps): JSX.Element {
  const portalContainer = usePortalContainer();
  // A footer only where there is one to draw: `null` or `false` from a
  // condition draws the list as it always was.
  const hasFooter = footer !== undefined && footer !== null && footer !== false;
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  // What the page had hidden when the picker opened. The picker's element
  // lands in a commit whose layout effects all run before its passive ones,
  // so this snapshot is the page before Radix's content effect marks it, and
  // the sweep after that effect lifts only the marks added on top of it. A
  // select that has never opened records nothing.
  const preOpenHiding = useRef<Map<Element, string> | null>(null);
  // The detach work a React 19 callback ref returned at its last attach.
  const callerDetach = useRef<(() => void) | null>(null);
  // A caller's ref still sees the node. A callback ref may return its own
  // detach work — observers disconnected, listeners removed — and React runs
  // that instead of handing the ref a null; a wrapper that forwards null
  // over it leaks what the caller released there. A ref that returns
  // nothing keeps the older contract and is called with null.
  const trackContent = useCallback(
    (node: HTMLDivElement | null) => {
      if (ref) {
        if (typeof ref === "function") {
          if (node === null) {
            const detach = callerDetach.current;
            callerDetach.current = null;
            if (detach) detach();
            else ref(null);
          } else {
            const returned = ref(node);
            callerDetach.current =
              typeof returned === "function" ? returned : null;
          }
        } else {
          ref.current = node;
        }
      }
      setContent(node);
    },
    [ref, setContent]
  );

  useIsomorphicLayoutEffect(() => {
    if (content === null) {
      preOpenHiding.current = null;
      return;
    }
    const hiding = new Map<Element, string>();
    for (const element of document.querySelectorAll("[aria-hidden]")) {
      const value = element.getAttribute("aria-hidden");
      if (value !== null) hiding.set(element, value);
    }
    preOpenHiding.current = hiding;
  }, [content]);

  useEffect(() => {
    if (content === null) return;
    unhidePageAroundPicker(preOpenHiding.current ?? new Map());
  }, [content]);

  return (
    <SelectPrimitive.Portal container={portalContainer}>
      {/* The 20rem fallback in max-h exists because the Radix variable is only
          set under popper positioning: where it is absent the clamp would
          resolve to nothing and a long option list (timezones) renders
          unbounded, overflowing the viewport. */}
      <SelectPrimitive.Content
        ref={trackContent}
        data-slot="select-content"
        className={cn(
          "relative bg-popover text-popover-foreground  border border-border shadow-none rounded-lg z-9999 max-h-(--radix-select-content-available-height,20rem) min-w-32 overflow-hidden data-[state=open]:animate-zoom-in-95 data-[state=closed]:animate-zoom-out-95 data-[side=bottom]:animate-slide-in-from-top-2 data-[side=left]:animate-slide-in-from-right-2 data-[side=right]:animate-slide-in-from-left-2 data-[side=top]:animate-slide-in-from-bottom-2",
          position === "popper" &&
            "data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1",
          className
        )}
        position={position}
        {...props}
      >
        {/* With a footer, the list shows a thin scrollbar of its own rather
            than the arrows drawn over its ends, which would cover the
            footer kept at its foot. */}
        {hasFooter ? null : <SelectScrollUpButton />}
        <SelectPrimitive.Viewport
          // Room at each end for the scroll arrows drawn over it, so a row
          // the keyboard moves to stops clear of them, never under one; with
          // a footer, room at the foot for the footer instead.
          className={cn(
            "p-1 scroll-py-7",
            position === "popper" &&
              "h-(--radix-select-trigger-height) w-full min-w-(--radix-select-trigger-width) scroll-my-1",
            hasFooter && "scroll-pb-14 [scrollbar-width:thin]!"
          )}
        >
          {children}
          {hasFooter ? (
            // Inside the viewport, after every row, so the items keep their
            // order for the arrow keys, Home, End and a screen reader (the
            // list orders its items by where they sit in the viewport); held
            // at the viewport's foot while the rows scroll under it.
            <div
              data-slot="select-footer"
              className="sticky -bottom-1 -mx-1 -mb-1 mt-1 border-t border-border bg-popover p-1"
            >
              {footer}
            </div>
          ) : null}
        </SelectPrimitive.Viewport>
        {hasFooter ? null : <SelectScrollDownButton />}
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

/** @experimental */
function SelectLabel({
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.Label>): JSX.Element {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("text-muted-foreground px-2 py-1.5 text-xs", className)}
      {...props}
    />
  );
}

/** @public */
function SelectItem({
  className,
  children,
  ...props
}: ComponentProps<typeof SelectPrimitive.Item>): JSX.Element {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        // The focused item's words stay the foreground colour: the primary is
        // a fill colour, and on a site whose brand primary is a mid-tone it
        // falls short of AA as small text. The primary's tint stays as the
        // highlight.
        "relative flex w-full cursor-pointer items-center gap-2 rounded-sm py-2 pr-8 pl-2 text-sm text-foreground outline-none select-none transition-colors hover-unified focus:bg-primary/5 focus:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-4",
        className
      )}
      {...props}
    >
      <span className="absolute right-2 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

/** @experimental */
function SelectSeparator({
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.Separator>): JSX.Element {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("bg-border pointer-events-none -mx-1 my-1 h-px", className)}
      {...props}
    />
  );
}

/** @experimental */
function SelectScrollUpButton({
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.ScrollUpButton>): JSX.Element {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      // Over the list's edge, not in its flow: an arrow that took room
      // would push every row down as it appeared, so a press landed on the
      // row above the one under the pointer.
      className={cn(
        "absolute inset-x-0 top-0 z-10 flex cursor-default items-center justify-center bg-popover py-1",
        className
      )}
      {...props}
    >
      <ChevronUp className="size-4" />
    </SelectPrimitive.ScrollUpButton>
  );
}

/** @experimental */
function SelectScrollDownButton({
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.ScrollDownButton>): JSX.Element {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      // Over the list's edge, not in its flow: an arrow that took room
      // would push every row down as it appeared, so a press landed on the
      // row above the one under the pointer.
      className={cn(
        "absolute inset-x-0 bottom-0 z-10 flex cursor-default items-center justify-center bg-popover py-1",
        className
      )}
      {...props}
    >
      <ChevronDown className="size-4" />
    </SelectPrimitive.ScrollDownButton>
  );
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  selectTriggerVariants,
  SelectValue,
};
