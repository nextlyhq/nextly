/**
 * What a file too large to upload is told, with the limit where it is known:
 * the dropzone's own refusal and a refusal from the server or its host read
 * alike.
 *
 * A module of its own so the media API, which every admin page's first load
 * holds, can say it without bringing the rest of `upload-limits.ts` (the
 * accepted types derived from the server's formats, the dropzone's error
 * wording) into that load. `upload-limits.ts` imports it for the dropzone's
 * own refusal, so the dropzone and the API say the same sentence.
 *
 * @module components/features/media-library/MediaUploadDropzone/too-large-text
 */

import { formatFileSize } from "@admin/lib/media-utils";

export function tooLargeText(maxSize: number | undefined): string {
  return maxSize === undefined
    ? "File is too large"
    : `File is too large (max ${formatFileSize(maxSize)})`;
}
