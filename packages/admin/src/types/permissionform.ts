import { z } from "@admin/lib/forms/form-zod";

export interface PermissionFormProps {
  isEdit?: boolean;
  initialData?: {
    name?: string;
    slug?: string;
    description?: string;
    systemPermission?: boolean;
  };
}

/** The permission form's schema: `zod/mini`, so no route ships zod's chained API. */
type PermissionFormSchema = z.ZodMiniObject<{
  name: z.ZodMiniString<string>;
  slug: z.ZodMiniString<string>;
}>;

function getPermissionFormSchema(_isEdit: boolean): PermissionFormSchema {
  return z.object({
    name: z.string().check(z.trim(), z.minLength(1, "Name is required")),
    slug: z.string().check(z.trim(), z.minLength(1, "Slug is required")),
  });
}

export const createPermissionFormSchema: PermissionFormSchema =
  getPermissionFormSchema(false);
export const editPermissionFormSchema: PermissionFormSchema =
  getPermissionFormSchema(true);

export type PermissionFormValues = {
  name: string;
  slug: string;
  description?: string;
  systemPermission?: boolean;
};
