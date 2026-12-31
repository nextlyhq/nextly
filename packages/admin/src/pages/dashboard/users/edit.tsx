"use client";

import {
  Alert,
  AlertDescription,
  Button,
  PageHeader,
  Skeleton,
  Spinner,
} from "@nextlyhq/ui";
import type { ReactElement } from "react";
import { useEffect, useRef } from "react";
import {
  useForm,
  FormProvider,
  type Control,
  type FieldValues,
} from "react-hook-form";

import {
  personFilters,
  useActivityLogShortcut,
} from "@admin/components/features/activity-log/activity-log-shortcuts";
import { AvatarUploader } from "@admin/components/features/user-management/avatar-uploader";
import { UserBreadcrumbs } from "@admin/components/features/user-management/breadcrumbs";
import { UserFormFields } from "@admin/components/features/user-management/form-fields";
import { UserCustomFields } from "@admin/components/features/users/UserCustomFields";
import { Activity } from "@admin/components/icons";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { PlaceTabs, TargetSlot } from "@admin/components/shared/target-slot";
import { toast } from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";
import { FORM_MIN_HEIGHT } from "@admin/constants/forms";
import { USER_MESSAGES } from "@admin/constants/messages";
import { ROUTES } from "@admin/constants/routes";
import { useRoles } from "@admin/hooks/queries/useRoles";
import { useUserFields } from "@admin/hooks/queries/useUserFields";
import { useUser, useUpdateUser } from "@admin/hooks/queries/useUsers";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";
import { useDocumentTitle } from "@admin/hooks/useDocumentTitle";
import { useLogout } from "@admin/hooks/useLogout";
import { useRouter } from "@admin/hooks/useRouter";
import { getErrorMessage } from "@admin/lib/errors/error-types";
import { useT } from "@admin/lib/i18n/I18nProvider";
import { navigateTo } from "@admin/lib/navigation";
import { validateUUID } from "@admin/lib/validation";
import {
  editUserFormSettings,
  editUserUpdates,
  type EditUserFormValues,
} from "@admin/types/userform";

import { ownSessionEndingMessage } from "./own-session-ending";

/**
 * EditUserPage Component
 *
 * Full-page form for editing existing users with TanStack Query integration.
 * Uses new design system components for consistent UI/UX.
 *
 * ## Features
 * - TanStack Query integration (useUser + useUpdateUser)
 * - Optimistic updates for instant UI feedback
 * - Automatic cache invalidation on success
 * - Loading states (Skeleton during fetch, Spinner during submit)
 * - Error states (Alert for fetch errors, toast for submit errors)
 * - Form validation with react-hook-form + zod
 * - Responsive layout (2-column on desktop, stacked on mobile)
 * - Breadcrumb navigation for context
 * - Avatar preview with fallback
 * - Dark mode support
 *
 * ## UX Improvements
 * - PageContainer for consistent spacing
 * - Inline validation (prevent errors before submit)
 * - Success toast + auto-navigation on success
 * - Password field optional (only for password reset)
 * - Pre-populated form with existing user data
 *
 * ## Future Enhancements (Ready for)
 * - Tabs (Profile, Permissions, Activity, Audit Logs)
 * - Related data sections (user's content, sessions)
 * - Inline actions (Reset Password, Send Email, Deactivate)
 * - Advanced permission matrix
 *
 * @example
 * ```tsx
 * // Accessed via: /admin/dashboard/users/edit/[id]
 * <EditUserPage />
 * ```
 */
export default function EditUserPage(): ReactElement {
  const { route } = useRouter();

  // Validate and extract userId from route params
  const rawId =
    route?.params?.id && typeof route.params.id === "string"
      ? route.params.id
      : null;

  // Validate UUID format using shared utility
  const userId = validateUUID(rawId);

  // TanStack Query: Fetch user data
  const {
    data: user,
    isLoading: isLoadingUser,
    error: userError,
    refetch: refetchUser,
  } = useUser(userId || undefined);
  // The tab names the user being edited: their name, or their email when they
  // have none, as the page shows them.
  useDocumentTitle(user?.name || user?.email);
  // The Activity log filtered to what this person did, the agents acting for
  // them included; undefined for a reader who may not open it.
  const activityHref = useActivityLogShortcut(personFilters(userId ?? ""));

  // TanStack Query: Fetch roles list
  const {
    data: rolesData,
    isLoading: isLoadingRoles,
    error: rolesError,
    refetch: refetchRoles,
  } = useRoles();

  // TanStack Query: Fetch user field definitions (for pre-populating custom fields)
  const { data: fieldsData } = useUserFields();

  // TanStack Query: Update user mutation
  const { mutate: updateUser, isPending: isUpdating } = useUpdateUser();

  // The signed-in user, to tell an edit of your own account from another's.
  const { user: signedInUser } = useDashboardUser();
  const t = useT();
  const logout = useLogout();

  // React Hook Form
  const form = useForm<EditUserFormValues>({
    // The resolver with every unmet rule kept, shared with the other user page.
    ...editUserFormSettings,
    defaultValues: {
      fullName: "",
      email: "",
      password: "",
      avatarUrl: "",
      roles: [],
    },
  });

  const {
    register,
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isDirty },
  } = form;

  const watchedFullName = watch("fullName");
  const watchedAvatar = watch("avatarUrl");

  // Populate form when user data loads (only if form hasn't been modified)
  // Using isDirty ensures background refetches can update the form if the user hasn't made changes yet
  useEffect(() => {
    if (user && !isDirty) {
      // Build custom field values from user data using field definitions
      const customFields: Record<string, unknown> = {};
      if (fieldsData?.fields) {
        const userRecord = user as unknown as Record<string, unknown>;
        for (const def of fieldsData.fields) {
          if (def.isActive && def.name in userRecord) {
            customFields[def.name] = userRecord[def.name];
          }
        }
      }

      reset({
        fullName: user.name || "",
        email: user.email || "",
        password: "", // Always empty (only for password reset)
        avatarUrl: user.image || "",
        active: user.isActive ?? true,
        roles: user.roles || [],
        customFields,
      });
    }
  }, [user, fieldsData, reset, isDirty]);

  // Use refs to avoid re-registering beforeunload listener on every form field change
  const isDirtyRef = useRef(isDirty);
  const isUpdatingRef = useRef(isUpdating);

  // Keep refs in sync with state
  useEffect(() => {
    isDirtyRef.current = isDirty;
    isUpdatingRef.current = isUpdating;
  }, [isDirty, isUpdating]);

  // Warn user before navigating away with unsaved changes
  // Only register the listener once to avoid memory leaks
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current && !isUpdatingRef.current) {
        e.preventDefault();
        // Modern browsers ignore custom messages, but still show a generic warning
        return (e.returnValue = USER_MESSAGES.UNSAVED_CHANGES_WARNING);
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []); // Empty dependency array - only register once

  // Handle form submission
  function onSubmit(values: EditUserFormValues) {
    if (!userId) {
      toast.error("Error", {
        description: USER_MESSAGES.MISSING_USER_ID,
      });
      return;
    }

    // What the request sends, from one tested mapping: the password goes
    // as entered, other fields as the form holds them.
    const updates = editUserUpdates(values);
    // Saving a new password or a deactivation for your OWN account ends
    // your own sessions with everyone else's, this one included.
    const signOutMessage = ownSessionEndingMessage({
      editedUserId: userId,
      signedInUserId: signedInUser?.id,
      updates,
    });

    updateUser(
      {
        userId,
        updates,
        ...(signOutMessage === null ? {} : { signInNotice: signOutMessage }),
      },
      {
        onSuccess: () => {
          if (signOutMessage) {
            // Signed out at once, with the reason, rather than left on a page
            // whose session can no longer renew and fails a few minutes on.
            void logout({ message: signOutMessage });
            return;
          }
          toast.success(USER_MESSAGES.UPDATE_SUCCESS_TITLE, {
            description: USER_MESSAGES.UPDATE_SUCCESS_DESC(values.fullName),
          });
          // Navigate back to users list
          navigateTo(ROUTES.USERS);
        },
        onError: (error: unknown) => {
          toast.error(USER_MESSAGES.UPDATE_ERROR_TITLE, {
            description: getErrorMessage(
              error,
              USER_MESSAGES.UPDATE_ERROR_DESC
            ),
          });
        },
      }
    );
  }

  const roles = rolesData?.items || [];

  /**
   * The page's measure, repeated on every branch on purpose.
   *
   * `form` because this page is a labelled form: an unbounded panel stretches a
   * short text input across the whole of it, which is the reason the measure
   * exists at all.
   *
   * Every branch carries it — loading, each error state, and the loaded page —
   * because they are the SAME page at different moments. Measuring only the
   * loaded one would leave the skeleton full-width and reflow the page the
   * instant data arrived, which reads as the layout breaking rather than as
   * content appearing.
   */
  // Error state: Invalid user ID
  if (!userId) {
    return (
      <PageContainer type="form">
        <Alert variant="destructive">
          <AlertDescription>{USER_MESSAGES.INVALID_USER_ID}</AlertDescription>
        </Alert>
        <div className="mt-6">
          <Link href={ROUTES.USERS}>
            <Button variant="outline">← Back to Users</Button>
          </Link>
        </div>
      </PageContainer>
    );
  }

  // Loading state: Fetching user data
  if (isLoadingUser || isLoadingRoles) {
    return (
      <PageContainer type="form">
        {/* Accessibility: Announce loading state to screen readers */}
        <div className="sr-only" role="status" aria-live="polite">
          Loading user data
          {isLoadingUser && isLoadingRoles ? " and roles" : ""}...
        </div>

        {/* Breadcrumbs skeleton */}
        <div className="mb-6">
          <Skeleton className="h-5 w-64" />
        </div>

        {/* Header skeleton */}
        <div className="mb-8">
          <Skeleton className="w-48 mb-2" />
          <Skeleton className="h-5 w-96" />
        </div>

        {/* Form skeleton */}
        <Skeleton className={`${FORM_MIN_HEIGHT} w-full rounded-md`} />
      </PageContainer>
    );
  }

  // Error state: Failed to fetch user
  if (userError) {
    return (
      <PageContainer type="form">
        <Alert variant="destructive">
          <AlertDescription className="flex items-center justify-between">
            <span>
              {getErrorMessage(userError, USER_MESSAGES.LOAD_USER_ERROR)}
            </span>
            <Button
              size="md"
              variant="outline"
              onClick={() => {
                void refetchUser();
              }}
              className="ml-2"
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
        <div className="mt-6">
          <Link href={ROUTES.USERS}>
            <Button variant="outline">← Back to Users</Button>
          </Link>
        </div>
      </PageContainer>
    );
  }

  // Error state: User not found
  if (!user) {
    return (
      <PageContainer type="form">
        <Alert variant="destructive">
          <AlertDescription>{USER_MESSAGES.USER_NOT_FOUND}</AlertDescription>
        </Alert>
        <div className="mt-6">
          <Link href={ROUTES.USERS}>
            <Button variant="outline">← Back to Users</Button>
          </Link>
        </div>
      </PageContainer>
    );
  }

  // What a plugin's block or tab on this page is told: who is looking, and
  // at whom. Held while the viewer is not known yet, so no contribution is
  // handed an id that is not theirs.
  const placeContext = signedInUser
    ? { userId: signedInUser.id, shownUserId: user.id }
    : null;

  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer type="form">
        {/* Breadcrumbs */}
        <div className="mb-6 empty:hidden">
          <UserBreadcrumbs currentPage="edit" />
        </div>

        {/* Page Header */}
        <PageHeader
          title="Edit User"
          description="Update user details, change roles, or reset the password."
          actions={
            <>
              <div className="flex items-center gap-3">
                <Link href={ROUTES.USERS}>
                  <Button type="button" variant="outline" disabled={isUpdating}>
                    Cancel
                  </Button>
                </Link>
                <Button
                  type="submit"
                  form="edit-user-form"
                  disabled={isUpdating || !!rolesError}
                >
                  {isUpdating ? (
                    <>
                      <Spinner size="md" className="mr-2" />
                      Saving Changes...
                    </>
                  ) : rolesError ? (
                    "Cannot Save (Roles Failed)"
                  ) : (
                    "Save Changes"
                  )}
                </Button>
              </div>
            </>
          }
        />

        {/* The page's own card is the `content` built-in: plugins' blocks
            draw around it and their tabs beside it, in the order sent. */}
        <PlaceTabs
          place="user.detail"
          context={placeContext}
          contentLabel={t("nextly.places.userDetail.content")}
        >
          <TargetSlot
            place="user.detail"
            context={placeContext}
            builtIns={{
              content: (
                <div className="bg-card  border border-border rounded-lg p-6  ">
                  {/* Avatar Section */}
                  <div className="flex flex-wrap items-center gap-4 mb-8 pb-8  border-b border-border">
                    <AvatarUploader
                      value={watchedAvatar ?? ""}
                      onChange={url =>
                        setValue("avatarUrl", url, {
                          shouldDirty: true,
                          shouldValidate: true,
                        })
                      }
                      fullName={watchedFullName || user?.name || ""}
                      disabled={isUpdating}
                      className="border border-border"
                      // Keep text-primary in both modes: on the dark bg-primary/20 tint it
                      // reads ~11:1, whereas the old dark:text-primary-foreground/80 (a
                      // color meant for solid primary fills) fell to ~1.45:1 on the tint.
                      fallbackClassName="bg-primary/5 text-primary dark:bg-primary/20"
                    />
                    <div className="flex-1">
                      <h2 className="text-xl font-semibold text-foreground">
                        {watchedFullName || user.name}
                      </h2>
                      <p className="text-sm text-muted-foreground">
                        {user.email}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        User ID: {user.id}
                      </p>
                    </div>
                    {activityHref ? (
                      // Wraps under the name on a phone rather than running
                      // past the card's edge.
                      <Button
                        asChild
                        variant="outline"
                        size="sm"
                        className="shrink-0 gap-2"
                      >
                        <Link href={activityHref}>
                          <Activity className="h-4 w-4" aria-hidden="true" />
                          View activity
                        </Link>
                      </Button>
                    ) : null}
                  </div>

                  {/* Form */}
                  <FormProvider {...form}>
                    <form
                      id="edit-user-form"
                      onSubmit={e => {
                        void handleSubmit(onSubmit)(e);
                      }}
                      className="space-y-8"
                    >
                      {/* Form Fields */}
                      <UserFormFields
                        mode="edit"
                        register={register}
                        control={control}
                        errors={errors}
                        roles={roles}
                        isLoadingRoles={isLoadingRoles}
                        rolesError={rolesError}
                        onRetryRoles={() => {
                          void refetchRoles();
                        }}
                        showActiveAccount={true}
                      />

                      <UserCustomFields
                        control={control as unknown as Control<FieldValues>}
                        errors={errors}
                        disabled={isUpdating}
                      />
                    </form>
                  </FormProvider>
                </div>
              ),
            }}
          />
        </PlaceTabs>
      </PageContainer>
    </QueryErrorBoundary>
  );
}
