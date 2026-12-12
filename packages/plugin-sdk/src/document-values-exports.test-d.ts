/**
 * The hooks a plugin reads and writes the document being edited through, as
 * the SDK publishes them: the named values or `null` outside an editor, and
 * one field's value, whether it may be written now, and a write that answers
 * whether it was taken; and every field of a type, each by its form path and
 * value, or `null` outside an editor.
 */
import { expectTypeOf } from "vitest";

import type {
  DocumentField,
  DocumentFieldOfType,
  useDocumentField,
  useDocumentFieldsOfType,
  useDocumentValues,
} from "@nextlyhq/plugin-sdk/admin";

expectTypeOf<{
  ofType: typeof useDocumentFieldsOfType;
  ofTypeShape: DocumentFieldOfType;
}>().toEqualTypeOf<{
  ofType: (
    fieldType: string
  ) =>
    | ((read?: { readonly saved?: boolean }) => readonly DocumentFieldOfType[])
    | null;
  ofTypeShape: { path: string; value: unknown; perLanguage: boolean };
}>();

expectTypeOf<{
  values: typeof useDocumentValues;
  field: typeof useDocumentField;
  shape: DocumentField;
}>().toEqualTypeOf<{
  values: (
    paths: readonly string[]
  ) => Readonly<Record<string, unknown>> | null;
  field: (path: string) => DocumentField | null;
  shape: {
    value: unknown;
    writable: boolean;
    set: (next: unknown) => boolean;
  };
}>();
