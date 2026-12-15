"use client";

import { Avatar, AvatarFallback, AvatarImage } from "@nextlyhq/ui";
import { useState, type ReactElement } from "react";

import { MediaPickerDialog } from "@admin/components/features/media-library/MediaPickerDialog";
import { Pencil, X } from "@admin/components/icons";
import { adminMediaSrc } from "@admin/lib/media-utils";
import { cn, getInitial } from "@admin/lib/utils";

export interface AvatarUploaderProps {
  /** Current avatar URL. Empty string means "no avatar". */
  value: string;
  /** Called with the new URL on pick, or with "" on remove. */
  onChange: (url: string) => void;
  /** Used for the initial-letter fallback and dynamic fallback color. */
  fullName: string;
  /** Disables both pencil and remove buttons. */
  disabled?: boolean;
  /**
   * Disables picking a new avatar alone, for someone who cannot open the
   * media library it picks from. Removing one stays available: it reads
   * nothing from the library.
   */
  pickerDisabled?: boolean;
  /**
   * Whether the picker offers uploading a new file and making a folder, which
   * need the create permission; picking from what is there needs only
   * reading. Offered when not said.
   */
  pickerAllowsUpload?: boolean;
  /** Optional className applied to the underlying <Avatar>. */
  className?: string;
  /** Optional className overriding the default <AvatarFallback> styling. */
  fallbackClassName?: string;
}

/**
 * Controlled avatar uploader. Parent owns `value` and updates it via `onChange`.
 */
export function AvatarUploader({
  value,
  onChange,
  fullName,
  disabled = false,
  pickerDisabled = false,
  pickerAllowsUpload = true,
  className,
  fallbackClassName,
}: AvatarUploaderProps): ReactElement {
  const [pickerOpen, setPickerOpen] = useState(false);

  const displayName = fullName || "New User";
  const initial = getInitial(fullName);

  return (
    <div className="relative inline-block">
      <Avatar size="2xl" className={className}>
        <AvatarImage
          src={adminMediaSrc(value)}
          alt={`Profile picture for ${displayName}`}
        />
        <AvatarFallback
          className={
            fallbackClassName ??
            cn("text-2xl font-medium bg-primary/5 text-primary")
          }
        >
          {initial}
        </AvatarFallback>
      </Avatar>

      <button
        type="button"
        onClick={() => setPickerOpen(true)}
        disabled={disabled || pickerDisabled}
        aria-label="Change avatar"
        className={cn(
          "absolute -bottom-1 -right-1 inline-flex h-7 w-7 items-center justify-center rounded-md",
          "bg-primary text-primary-foreground shadow-sm  border border-border border-background",
          "hover:bg-primary-hover focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
          "disabled:opacity-50 disabled:cursor-not-allowed"
        )}
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>

      {value && (
        // The `-solid` emphasis fill, paired with an on-color ink that flips: `text-destructive-foreground` is white on the light fill and BLACK on the lighter dark-mode fill (6.90:1). One ink cannot clear 4.5:1 on both, which is why the token flips rather than the fill compensating. The LIGHT pairing is 3.84:1 and does NOT clear it: the fill takes the reference red, and that failure is recorded in packages/ui/src/styles/contrast/accepted.ts rather than fixed here.
        <button
          type="button"
          onClick={() => onChange("")}
          disabled={disabled}
          aria-label="Remove avatar"
          className={cn(
            "absolute -top-1 -right-1 inline-flex h-6 w-6 items-center justify-center rounded-md",
            "bg-destructive-solid text-destructive-foreground shadow-sm  border border-border border-background",
            "hover:bg-destructive-hover focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
            "disabled:opacity-50 disabled:cursor-not-allowed"
          )}
        >
          <X className="h-3 w-3" />
        </button>
      )}

      {pickerOpen && (
        <MediaPickerDialog
          mode="single"
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          accept="image/*"
          allowCreate={pickerAllowsUpload}
          title="Select Avatar"
          onSelect={media => {
            const url = media[0]?.url;
            if (url) onChange(url);
            setPickerOpen(false);
          }}
        />
      )}
    </div>
  );
}
