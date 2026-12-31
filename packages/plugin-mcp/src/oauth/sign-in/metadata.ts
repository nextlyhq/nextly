/**
 * The two documents an AI app reads to find out how to sign in: what protects
 * the MCP endpoint (RFC 9728), and what its authorization server can do
 * (RFC 8414).
 *
 * An app that identifies itself by a client metadata document signs in only
 * where the server says both `client_id_metadata_document_supported` and the
 * `none` authentication method; without either it tries to register itself,
 * which this site doesn't offer. So there is no `registration_endpoint`, and
 * no `revocation_endpoint` while none is served.
 *
 * @module oauth/sign-in/metadata
 */
import type { SignInAddress } from "./address";
import { REQUESTABLE_SCOPES, RESOURCE_SCOPES } from "./scopes";

/** Where a person reads what the endpoint is. */
const DOCUMENTATION = "https://nextlyhq.com/docs/plugins/mcp";

/** The protected resource's metadata. */
export function protectedResourceMetadata(
  address: SignInAddress
): Record<string, unknown> {
  return {
    resource: address.resource,
    authorization_servers: [address.issuer],
    scopes_supported: [...RESOURCE_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Nextly",
    resource_documentation: DOCUMENTATION,
  };
}

/**
 * The endpoint's challenge to a request with no good credential (RFC 6750 §3):
 * where its metadata is, at the site's root under the endpoint's own path (RFC
 * 9728 §3.1), and what an app may ask for. With a credential that isn't good it
 * says so, and never in what way.
 */
export function endpointChallenge(
  { issuer, doorPath }: SignInAddress,
  credential: "none" | "invalid"
): string {
  return [
    `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource${doorPath}"`,
    `scope="${RESOURCE_SCOPES.join(" ")}"`,
    ...(credential === "invalid" ? ['error="invalid_token"'] : []),
  ].join(", ");
}

/** The authorization server's metadata. */
export function authorizationServerMetadata(
  address: SignInAddress
): Record<string, unknown> {
  return {
    issuer: address.issuer,
    authorization_endpoint: `${address.resource}/oauth/authorize`,
    token_endpoint: `${address.resource}/oauth/token`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...REQUESTABLE_SCOPES],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: DOCUMENTATION,
  };
}
