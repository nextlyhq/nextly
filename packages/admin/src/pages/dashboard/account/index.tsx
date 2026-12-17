"use client";

/**
 * The signed-in person's own Account settings, at `/admin/account`.
 *
 * Every signed-in person may open it: it reads and writes only their own row,
 * through `/me`. It sits on its own, not under Settings, and shows in order:
 * Profile, the `profile` built-in, which edits their name and avatar and shows
 * their email, which only an administrator changes; Password; Language; and
 * Notifications. Password and Notifications are held places, drawn once their
 * content exists (`account-held-sections`), and Language only while there is
 * a language to choose. Around Profile is the account place, where plugins add
 * blocks and tabs.
 *
 * @module pages/dashboard/account
 */
import {
  Alert,
  AlertDescription,
  Button,
  FieldShell,
  FormSection,
  Input,
  PageHeader,
  Spinner,
} from "@nextlyhq/ui";
import type { ComponentType, ReactElement } from "react";

import { AvatarUploader } from "@admin/components/features/user-management/avatar-uploader";
import { PageContainer } from "@admin/components/layout/page-container";
import { Breadcrumbs } from "@admin/components/shared/breadcrumbs";
import { PlaceTabs, TargetSlot } from "@admin/components/shared/target-slot";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";
import { useT } from "@admin/lib/i18n/I18nProvider";

import { ACCOUNT_HELD_SECTIONS } from "./account-held-sections";
import { AccountLanguageSection } from "./AccountLanguageSection";
import { ACCOUNT_NAME_MAX, useAccountProfile } from "./useAccountProfile";

/** A held section under its heading, or nothing while it has no content. */
function HeldSection({
  label,
  content: Content,
}: {
  label: string;
  content: ComponentType | null;
}): ReactElement | null {
  if (Content === null) return null;
  return (
    <FormSection label={label}>
      <Content />
    </FormSection>
  );
}

export default function AccountPage(): ReactElement {
  const t = useT();
  const { user, isLoading, error } = useDashboardUser();
  const profile = useAccountProfile(user);
  // The avatar is picked from the media library, which only a reader of media
  // can open; anyone else is not offered the picker that would fail, and can
  // still remove the avatar they have.
  const { hasPermission } = useCurrentUserPermissions();
  const mayPickAvatar = hasPermission("read-media");
  // And uploading a new picture, or making a folder, in that picker needs the
  // create permission: offered only to someone who holds it.
  const mayUploadAvatar = hasPermission("create-media");

  if (isLoading) {
    return (
      <PageContainer type="form">
        <Spinner size="md" />
      </PageContainer>
    );
  }
  if (!user || error) {
    return (
      <PageContainer type="form">
        <Alert variant="destructive">
          <AlertDescription>{t("nextly.account.loadFailed")}</AlertDescription>
        </Alert>
      </PageContainer>
    );
  }

  // What a plugin's block or tab on this page is told: whose account it is.
  const placeContext = { userId: user.id };

  return (
    <PageContainer type="form">
      <PageHeader
        title={t("nextly.account.title")}
        description={t("nextly.account.description")}
        // The page's trail is its own name alone: it belongs to no section.
        breadcrumbs={
          <Breadcrumbs items={[{ label: t("nextly.account.title") }]} />
        }
      />

      {/* The Profile section is the `profile` built-in: plugins' blocks draw
          around it, in the order sent, and their tabs beside the page's own. */}
      <PlaceTabs
        place="account"
        context={placeContext}
        contentLabel={t("nextly.places.account.content")}
      >
        {/* One column with one gap between its sections and any plugin
            block among them, as the other form pages space theirs. */}
        <div className="flex flex-col gap-8">
          <TargetSlot
            place="account"
            context={placeContext}
            builtIns={{
              profile: (
                <FormSection label={t("nextly.account.profile")}>
                  <form
                    id="account-profile-form"
                    className="space-y-6"
                    onSubmit={event => {
                      event.preventDefault();
                      profile.save();
                    }}
                  >
                    <div className="flex items-center gap-4">
                      <AvatarUploader
                        value={profile.image}
                        onChange={profile.setImage}
                        fullName={profile.name || user.name}
                        disabled={profile.saving}
                        pickerDisabled={!mayPickAvatar}
                        pickerAllowsUpload={mayUploadAvatar}
                        className="border border-border"
                        // As the user edit page draws it: text-primary on the
                        // primary tint reads in both modes.
                        fallbackClassName="bg-primary/5 text-primary dark:bg-primary/20"
                      />
                      <p className="text-sm text-muted-foreground">
                        {user.email}
                      </p>
                    </div>

                    <FieldShell
                      label={t("nextly.account.name")}
                      error={
                        profile.nameMissing
                          ? t("nextly.account.nameRequired")
                          : profile.nameTooLong
                            ? t("nextly.account.nameTooLong", {
                                max: ACCOUNT_NAME_MAX,
                              })
                            : undefined
                      }
                    >
                      {({ id, describedBy, invalid }) => (
                        <Input
                          id={id}
                          aria-describedby={describedBy}
                          aria-invalid={invalid}
                          value={profile.name}
                          onChange={event =>
                            profile.setName(event.target.value)
                          }
                          disabled={profile.saving}
                          autoComplete="name"
                          maxLength={ACCOUNT_NAME_MAX}
                        />
                      )}
                    </FieldShell>

                    <FieldShell
                      label={t("nextly.account.email")}
                      description={t("nextly.account.emailHint")}
                    >
                      {({ id, describedBy }) => (
                        <Input
                          id={id}
                          aria-describedby={describedBy}
                          value={user.email}
                          readOnly
                        />
                      )}
                    </FieldShell>

                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        disabled={
                          profile.saving ||
                          profile.nameMissing ||
                          profile.nameTooLong ||
                          !profile.changed
                        }
                      >
                        {profile.saving
                          ? t("nextly.account.saving")
                          : t("nextly.account.save")}
                      </Button>
                    </div>
                  </form>
                </FormSection>
              ),
            }}
          />
          {/* The page's other sections are part of its own tab: a plugin's tab
            shows in their place, not above them. */}
          <HeldSection
            label={t("nextly.account.password")}
            content={ACCOUNT_HELD_SECTIONS.password}
          />
          <AccountLanguageSection />
          <HeldSection
            label={t("nextly.account.notifications")}
            content={ACCOUNT_HELD_SECTIONS.notifications}
          />
        </div>
      </PlaceTabs>
    </PageContainer>
  );
}
