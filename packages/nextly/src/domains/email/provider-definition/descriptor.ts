/**
 * The descriptor of a registered provider that the admin reads: only its
 * publishable fields and availability.
 */

import type {
  EmailProviderConfigField,
  EmailProviderDescriptor,
  ProviderAvailability,
  RegisteredEmailProvider,
} from "./types";

export function toDescriptor(
  provider: RegisteredEmailProvider
): EmailProviderDescriptor {
  return {
    type: provider.type,
    label: provider.label,
    description: provider.description,
    docsUrl: provider.docsUrl,
    senderGuidance: provider.senderGuidance,
    capabilities: {
      ...provider.capabilities,
      // Derived, not echoed: a definition that claims the capability without
      // supplying a probe would advertise a button that cannot do anything.
      // Derived from the callback that actually exists, not from either
      // declared flag. `RegisteredEmailProvider` is structural, so a hand-built
      // provider can set `hasConnectionTest: true` and omit the callback -- the
      // descriptor would then advertise a probe the service cannot find.
      connectionTest:
        provider.capabilities?.connectionTest === true &&
        typeof provider.testConnectionFrom === "function",
    },
    configFields: provider.configFields.map(publishableField),
    availability: publishableAvailability(provider),
  };
}

/**
 * Whether this provider can run here, in the shape a client may receive.
 *
 * Asked at descriptor time rather than read from a stored flag: availability is
 * a property of the machine, and a value captured at module load would keep
 * reporting the state the process started in after an operator installs the
 * package and restarts.
 *
 * Rebuilt key by key for the reason `publishableField` is: the definition is a
 * structural type, so a JavaScript plugin can return an object carrying
 * anything, and a spread would publish all of it to every client holding read.
 */
function publishableAvailability(
  provider: RegisteredEmailProvider
): ProviderAvailability {
  let reported: ProviderAvailability;

  try {
    reported = provider.checkAvailability?.() ?? { status: "ready" };
  } catch {
    // A provider that cannot answer the question is not one to offer. Failing
    // the whole catalog instead would let one badly written plugin take the
    // Settings page down for every other provider on the install.
    return {
      status: "needs-dependency",
      packageName: provider.type,
      installCommand: `Check what the ${provider.label} provider requires before selecting it.`,
    };
  }

  if (reported.status === "ready") return { status: "ready" };

  return {
    status: "needs-dependency",
    packageName: reported.packageName,
    installCommand: reported.installCommand,
    ...(reported.docsUrl !== undefined ? { docsUrl: reported.docsUrl } : {}),
  };
}

/**
 * One config field, rebuilt from the properties a descriptor declares.
 *
 * Copied key by key rather than spread. `EmailProviderConfigField` is a
 * structural type on a structural definition, so a JavaScript plugin or a
 * hand-built provider can hang anything it likes off a field -- an operational
 * `value`, a `credentials` blob -- and a spread publishes all of it to every
 * client holding read or create. Registration ignores the extra property,
 * which is exactly why nothing else would notice it leaving.
 *
 * An allowlist rather than a list of things to strip: a denylist is wrong the
 * moment someone invents a key nobody thought of, and the set of keys a
 * descriptor MEANS is already written down as this interface.
 *
 * A default on a secret field is withheld even though registration refuses
 * one, for the same structural reason. The field is still described; only its
 * value is withheld.
 */
function publishableField(
  field: EmailProviderConfigField
): EmailProviderConfigField {
  const withheldDefault = field.secret === true;

  return {
    name: field.name,
    label: field.label,
    kind: field.kind,
    ...(field.required !== undefined ? { required: field.required } : {}),
    ...(field.default !== undefined && !withheldDefault
      ? { default: field.default }
      : {}),
    ...(field.help !== undefined ? { help: field.help } : {}),
    ...(field.placeholder !== undefined
      ? { placeholder: field.placeholder }
      : {}),
    ...(field.options !== undefined
      ? {
          options: field.options.map(option => ({
            value: option.value,
            label: option.label,
          })),
        }
      : {}),
    ...(field.secret !== undefined ? { secret: field.secret } : {}),
    ...(field.constraints !== undefined
      ? {
          constraints: {
            ...(field.constraints.min !== undefined
              ? { min: field.constraints.min }
              : {}),
            ...(field.constraints.max !== undefined
              ? { max: field.constraints.max }
              : {}),
            ...(field.constraints.maxLength !== undefined
              ? { maxLength: field.constraints.maxLength }
              : {}),
          },
        }
      : {}),
    ...(field.blankAs !== undefined ? { blankAs: field.blankAs } : {}),
  };
}
