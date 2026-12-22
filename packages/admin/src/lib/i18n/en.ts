/**
 * The admin's own strings in English: the catalog every other interface
 * language falls back to, and the list of keys the admin may ask for.
 *
 * A key is named for where its string is shown, so a screen's strings sit
 * together. A `{name}` in a string is a parameter the caller fills in.
 *
 * Every key begins with `nextly.`, the segment startup reserves for the
 * admin's own strings: a plugin's keys begin with its own slug, and a plugin
 * slugged `nextly` may declare none, so no plugin key can stand in for one of
 * these.
 *
 * @module lib/i18n/en
 */
export const en = {
  "nextly.errors.page.title": "Something went wrong",
  "nextly.errors.page.description.development":
    "An unexpected error occurred while loading this page. Check the console for more details.",
  "nextly.errors.page.description":
    "An unexpected error occurred while loading this page. Please try reloading or contact support if the problem persists.",
  "nextly.errors.page.reload": "Reload page",
  "nextly.errors.page.retry": "Try again",
  "nextly.errors.page.home": "Go home",
  // The labels of the development-only error boxes. Those boxes are folded out
  // of a production build, and these two strings go with them: the ternary
  // sits here, not in a helper, so the build's folding can drop the text. A
  // string left in the catalog ships to every production user. Each says
  // its type because the published declarations are written without inference.
  "nextly.errors.page.details": (process.env.NODE_ENV === "production"
    ? ""
    : "View technical details") as string,
  "nextly.errors.section.title": "Error loading section",
  "nextly.errors.section.description":
    "An error occurred while loading this section. Please try again.",
  "nextly.errors.section.details": (process.env.NODE_ENV === "production"
    ? ""
    : "Error details") as string,
  "nextly.errors.section.retry": "Try Again",
  "nextly.errors.inline.message": "Error loading content",
  "nextly.errors.inline.development": "Error: {message}",
  "nextly.status.back": "Go back",
  "nextly.status.dashboard": "Go to dashboard",
  "nextly.status.notFound.label": "Page Not Found",
  "nextly.status.notFound.title": "Oops! This page doesn't exist",
  "nextly.status.notFound.description":
    "The page you're looking for may have been moved, deleted, or the URL might be incorrect.",
  "nextly.status.noAccess.label": "No access",
  "nextly.status.noAccess.title.collection":
    "You don't have access to this collection",
  "nextly.status.noAccess.title.single": "You don't have access to this Single",
  "nextly.status.noAccess.title.page": "You don't have access to this page",
  "nextly.status.noAccess.description":
    "Your account doesn't have permission to open it. If you need it, ask an admin.",
  "nextly.status.pluginMissing.label": "Plugin not installed",
  "nextly.status.pluginMissing.title":
    "This page needs a plugin that isn't installed on this site",
  "nextly.status.pluginMissing.description":
    "Once the plugin that adds it is installed, this page opens here.",
  "nextly.status.pluginMissing.descriptionNamed":
    "It comes with the {plugin} plugin. Once that is installed, this page opens here.",
  "nextly.status.pluginDisabled.label": "Plugin disabled",
  "nextly.status.pluginDisabled.title":
    "This page needs a plugin that is disabled on this site",
  "nextly.status.pluginDisabled.description":
    "It comes with the {plugin} plugin, which is turned off. Once it is turned on, this page opens here.",
  "nextly.pagination.label": "Pagination",
  "nextly.pagination.first": "Go to first page",
  "nextly.pagination.previous": "Go to previous page",
  "nextly.pagination.next": "Go to next page",
  "nextly.pagination.last": "Go to last page",
  "nextly.pagination.page": "Go to page {page}",
  "nextly.search.placeholder": "Search...",
  "nextly.search.clear": "Clear search",
  "nextly.userMenu.interfaceLanguage": "Interface language",
  "nextly.userMenu.followBrowser": "Follow the browser",
  "nextly.userMenu.unavailable": "{language} (not available)",
  "nextly.userMenu.saveFailed": "Your interface language could not be saved.",
  "nextly.places.userDetail.content": "Profile",
  "nextly.places.settings.content": "General",
  "nextly.places.document.content": "Content",
  "nextly.places.unavailable": "This part of the page couldn't be loaded.",
  // A contributed tab's name as a screen reader hears it while the tab shows
  // a count: what it shows, its label and the count as drawn, then what the
  // count means in words. It begins with what is shown, so a person naming
  // the tab by what they see reaches it.
  "nextly.places.tabWithBadge": "{tab} {count}, {badge}",
  // A tab's count past what is drawn in full.
  "nextly.places.tabBadgeOverflow": "{count}+",
  // The page's own tab, beside a plugin's: every section of Account settings.
  "nextly.places.account.content": "General",
  "nextly.account.title": "Account settings",
  "nextly.account.description":
    "Your profile, and how the admin works for you.",
  "nextly.account.name": "Name",
  "nextly.account.nameRequired": "Enter your name.",
  "nextly.account.nameTooLong": "Keep your name to {max} characters.",
  "nextly.account.email": "Email",
  "nextly.account.emailHint": "Ask an administrator to change your email.",
  "nextly.account.save": "Save changes",
  "nextly.account.saving": "Saving…",
  "nextly.account.saved": "Your profile was saved.",
  "nextly.account.saveFailed": "Your profile could not be saved.",
  "nextly.account.loadFailed": "Your account could not be loaded.",
  // Account settings' sections, in the order the page draws them.
  "nextly.account.profile": "Profile",
  "nextly.account.password": "Password",
  "nextly.account.language": "Language",
  "nextly.account.languageHint":
    "The language the admin is shown in for you. Follow the browser to use your browser's language when the admin has it.",
  "nextly.account.notifications": "Notifications",
  // The Password section: changing one's own password, or, for an account
  // with none set, that there is none to change. The new password's own rule messages are the
  // shared password rule's, as every admin form that sets a password shows.
  "nextly.account.passwordIntro":
    "Changing your password signs you out everywhere, this browser included.",
  "nextly.account.currentPassword": "Current password",
  "nextly.account.newPassword": "New password",
  "nextly.account.newPasswordHint":
    "At least {min} characters, and not a commonly used password.",
  "nextly.account.confirmPassword": "New password again",
  "nextly.account.currentPasswordRequired": "Enter your current password.",
  "nextly.account.currentPasswordWrong": "That isn't your current password.",
  "nextly.account.confirmPasswordRequired": "Enter the new password again.",
  "nextly.account.passwordsDiffer": "The two new passwords don't match.",
  "nextly.account.passwordRefused":
    "The site's password rules refused this password. Choose another.",
  "nextly.account.changePassword": "Change password",
  "nextly.account.changingPassword": "Changing…",
  "nextly.account.passwordChanged":
    "Your password was changed, and every session was signed out. Sign in with your new password.",
  "nextly.account.passwordChangeFailed": "Your password could not be changed.",
  "nextly.account.goToSignIn": "Go to sign in",
  "nextly.account.noPassword":
    "This account has no password set, so there is none to change here. If you sign in with single sign-on, you don't need one.",
} as const;
