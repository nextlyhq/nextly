/**
 * A dialog's save: whether it is running, and the refusal it met, if any.
 *
 * @module admin/client/use-save
 */
import { useEffect, useRef, useState } from "react";

/** What a save answers: null when saved, else why not. */
export type SaveAnswer = Promise<string | null>;

/**
 * A save that reports while it runs and keeps the refusal it met: `run`
 * calls `send` once at a time, calling `onSaved` on success and keeping the
 * reason otherwise. A save that finishes after its dialog has closed says
 * nothing: `onSaved` would close whatever dialog is open by then.
 */
export function useSave(onSaved: () => void): {
  saving: boolean;
  refused: string | null;
  clear: () => void;
  run: (send: () => SaveAnswer) => Promise<void>;
} {
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = async (send: () => SaveAnswer) => {
    if (saving) return;
    setSaving(true);
    const why = await send();
    if (!mounted.current) return;
    setSaving(false);
    if (why === null) onSaved();
    else setRefused(why);
  };
  return { saving, refused, clear: () => setRefused(null), run };
}
