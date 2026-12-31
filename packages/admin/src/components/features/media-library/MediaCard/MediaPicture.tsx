"use client";

/**
 * One media item's picture, as a library tile, a list row and the media
 * picker draw it, and how it arrives:
 *
 * - a picture the browser already holds is drawn at full opacity in the
 *   first frame its tile appears, with no fade, so coming back to Media shows
 *   every picture at once;
 * - a picture still downloading is hidden while its box, at its final size,
 *   shows the item's main color (its own neutral backdrop for an item without
 *   one), and fades in over about 100 ms when it arrives (at once where the
 *   person asks for reduced motion), the color fading out with it;
 * - the first screen's pictures load at once and the rest only as they near
 *   the view.
 *
 * Whether the picture is already there is read from the image element itself
 * before the browser paints (a layout effect): an image the browser has in
 * memory is complete, with a width, as soon as its element exists.
 */

import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";

import { DEFAULT_MEDIA_SKELETON_COUNT } from "@admin/constants/media";
import { cn } from "@admin/lib/utils";

/**
 * How many items make Media's first screen, in the grid, the list and the
 * picker: their pictures load at once, and the rest lazily. The same count the
 * loading outlines draw, so what waits and what arrives first agree.
 */
export const MEDIA_FIRST_SCREEN_COUNT = DEFAULT_MEDIA_SKELETON_COUNT;

/** Whether the item at `index` in a page is on the first screen. */
export function isOnFirstScreen(index: number): boolean {
  return index < MEDIA_FIRST_SCREEN_COUNT;
}

type MediaPictureProps = {
  src: string;
  alt: string;
  /** Load at once, as the first screen's pictures do, rather than lazily. */
  eager: boolean;
  /** How the picture sits in its box (size and fit). */
  className?: string;
  /**
   * The color the box shows while the picture downloads: the item's main
   * color. Without one the box's own neutral backdrop shows. The box must be
   * positioned (`relative`), since the color fills it.
   */
  placeholderColor?: string;
  onError?: () => void;
};

/** The picture, drawn afresh for each address so a new file arrives anew. */
export function MediaPicture(props: MediaPictureProps): React.JSX.Element {
  return <ArrivingPicture key={props.src} {...props} />;
}

/**
 * How the picture is on screen: still to be read from the element, waiting
 * hidden for its download, or shown. `fades` is whether it waited, which is
 * the only case that fades in.
 */
type Arrival = { shown: boolean; fades: boolean };

function ArrivingPicture({
  src,
  alt,
  eager,
  className,
  placeholderColor,
  onError,
}: MediaPictureProps): React.JSX.Element {
  const imageRef = useRef<HTMLImageElement>(null);
  const [arrival, setArrival] = useState<Arrival>({
    shown: false,
    fades: false,
  });

  // Before the first paint: a picture the browser already holds is shown
  // as it is, and only one still to come is set to fade in.
  useLayoutEffect(() => {
    const image = imageRef.current;
    const alreadyThere =
      image !== null && image.complete && image.naturalWidth > 0;
    setArrival(
      alreadyThere
        ? { shown: true, fades: false }
        : { shown: false, fades: true }
    );
  }, []);

  // A picture that waited fades in, and its color fades out with it, so the
  // box goes from the color to the picture on its neutral backdrop.
  const fade =
    arrival.fades &&
    "transition-opacity duration-100 ease-out motion-reduce:transition-none";

  return (
    <>
      {placeholderColor === undefined ? null : (
        <span
          aria-hidden="true"
          data-media-placeholder=""
          // The item's own color, a value from its record, not a theme
          // color: only a `#rrggbb` reaches here (`mediaPlaceholderColor`).
          style={{ backgroundColor: placeholderColor }}
          className={cn(
            "pointer-events-none absolute inset-0",
            arrival.shown ? "opacity-0" : "opacity-100",
            fade
          )}
        />
      )}
      <img
        ref={imageRef}
        src={src}
        alt={alt}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        onLoad={() => setArrival(current => ({ ...current, shown: true }))}
        onError={onError}
        // Positioned, so it is drawn above the color, which is positioned
        // too.
        className={cn(
          "relative",
          className,
          arrival.shown ? "opacity-100" : "opacity-0",
          fade
        )}
      />
    </>
  );
}
