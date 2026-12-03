"use client";

/**
 * One media item's picture, as a library tile, a list row and the media
 * picker draw it, and how it arrives:
 *
 * - a picture the browser already holds is drawn at full opacity in the
 *   first frame its tile appears, with no fade, so coming back to Media shows
 *   every picture at once;
 * - a picture still downloading is hidden over the box's own backdrop, which
 *   holds its space at its final size, and fades in over about 100 ms when it
 *   arrives (at once where the person asks for reduced motion);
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

  return (
    <img
      ref={imageRef}
      src={src}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onLoad={() => setArrival(current => ({ ...current, shown: true }))}
      onError={onError}
      className={cn(
        className,
        arrival.shown ? "opacity-100" : "opacity-0",
        arrival.fades &&
          "transition-opacity duration-100 ease-out motion-reduce:transition-none"
      )}
    />
  );
}
