/**
 * The email provider descriptor's wire contract, for the client that reads it.
 *
 * A types-only entry point. The provider catalog route builds each descriptor
 * with `toDescriptor`, and the admin renders the form from it; deriving the
 * admin's types from these, rather than mirroring them, means a field added on
 * one side cannot silently drift from the other.
 *
 * Only types leave here, so importing this pulls no code at all: no registry,
 * no route handler.
 *
 * @module api/email-provider-descriptor-types
 */
export type {
  EmailProviderCapabilities,
  EmailProviderConfigField,
  EmailProviderDescriptor,
  ProviderAvailability,
} from "../domains/email/provider-definition";
