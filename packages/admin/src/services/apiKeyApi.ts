/**
 * API Key API Service
 *
 * API client for managing API keys. Supports listing, creating,
 * updating, and revoking keys. Every endpoint uses the shared
 * `fetcher` typed against the canonical envelope helpers
 * (`ListResponse`, `MutationResponse`, `ActionResponse`) from
 * `lib/api/response-types.ts`.
 *
 * @example
 * ```ts
 * import { apiKeyApi } from '@admin/services/apiKeyApi';
 *
 * const { data, meta } = await apiKeyApi.fetchApiKeys();
 * const { doc, key } = await apiKeyApi.createApiKey({ name: 'CI Key', tokenType: 'read-only', expiresIn: '30d' });
 * ```
 */

import { fetcher } from "../lib/api/fetcher";
import type {
  ActionResponse,
  ListResponse,
  MutationResponse,
} from "../lib/api/response-types";

// ============================================================
// Types
// ============================================================

export type ApiKeyTokenType = "read-only" | "full-access" | "role-based";
export type ApiKeyExpiresIn = "7d" | "30d" | "90d" | "unlimited";

/** Metadata shape returned by the backend for every key. The raw secret is never included. */
export interface ApiKeyMeta {
  id: string;
  name: string;
  description: string | null;
  /** First 16 characters of the key — e.g. "nx_live_abcdefgh". Used for masked display only. */
  keyPrefix: string;
  tokenType: ApiKeyTokenType;
  /** Populated only when tokenType is "role-based". */
  role: { id: string; name: string; slug: string } | null;
  /** ISO 8601 timestamp, or null when the key never expires. */
  expiresAt: string | null;
  /** ISO 8601 timestamp, or null when the key has never been used. */
  lastUsedAt: string | null;
  isActive: boolean;
  /**
   * Whether an admin marked the key as an agent's: its calls are recorded as
   * an agent's and follow the rules agents follow.
   */
  forAgent: boolean;
  createdAt: string;
  updatedAt: string;
  /** The key's owner, or null once their account no longer exists. */
  owner: ApiKeyOwner | null;
}

/**
 * The person who created a key. A read-only or full-access key follows this
 * person's permissions as they change.
 */
export interface ApiKeyOwner {
  id: string;
  name: string | null;
  email: string;
}

export interface CreateApiKeyPayload {
  name: string;
  description?: string;
  tokenType: ApiKeyTokenType;
  /** Required when tokenType is "role-based"; must be absent otherwise. */
  roleId?: string;
  expiresIn: ApiKeyExpiresIn;
  /** Mark the key as an agent's. Omitted, an ordinary key. */
  forAgent?: boolean;
}

export interface UpdateApiKeyPayload {
  /** Omit to leave unchanged. */
  name?: string;
  /** Omit to leave unchanged. Pass null to explicitly clear. */
  description?: string | null;
  /** Mark the key as an agent's, or take the mark off. Omit to leave it. */
  forAgent?: boolean;
}

export interface ApiKeyListMeta {
  total: number;
}

export interface ApiKeyListResponse {
  data: ApiKeyMeta[];
  meta: ApiKeyListMeta;
}

/** One permission a key would hold, as the server resolves it. */
export interface ApiKeyAbility {
  slug: string;
  action: string;
  resource: string;
}

/** The type and role a key summary is asked for. */
export interface ApiKeyAbilitiesQuery {
  tokenType: ApiKeyTokenType;
  /** Only for a role-based key. */
  roleId?: string;
}

/** Returned by createApiKey. `key` is the one-time raw secret — shown once, never retrievable again. */
export interface CreateApiKeyResult {
  doc: ApiKeyMeta;
  key: string;
}

// ============================================================
// API Functions
// ============================================================

/**
 * List all API keys visible to the authenticated user.
 *
 * Super-admins see keys across all users. Regular users see only
 * their own. Returns the legacy `{ data, meta: { total } }` projection.
 */
export async function fetchApiKeys(): Promise<ApiKeyListResponse> {
  const result = await fetcher<ListResponse<ApiKeyMeta>>("/api-keys", {}, true);
  return {
    data: result.items,
    meta: { total: result.meta.total },
  };
}

/**
 * What a key the signed-in person creates now, of this type and role, would
 * be able to do: the server's answer, from the same resolution the key's own
 * requests use, so the form never guesses it from the viewer's permissions.
 *
 * Refused as creating that key would be (a role above its creator, say).
 *
 * @experimental Follows the key form's summary while that screen settles.
 */
export async function fetchApiKeyAbilities(
  query: ApiKeyAbilitiesQuery
): Promise<ApiKeyAbility[]> {
  const params = new URLSearchParams({ tokenType: query.tokenType });
  if (query.roleId) params.set("roleId", query.roleId);
  const result = await fetcher<ListResponse<ApiKeyAbility>>(
    `/api-keys/abilities?${params.toString()}`,
    {},
    true
  );
  return result.items;
}

/**
 * Create a new API key.
 *
 * Session-only — cannot be called via an existing API key.
 * The raw `key` in the result is shown exactly once; it is never
 * stored and cannot be retrieved again.
 */
export async function createApiKey(
  input: CreateApiKeyPayload
): Promise<CreateApiKeyResult> {
  const result = await fetcher<MutationResponse<CreateApiKeyResult>>(
    "/api-keys",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    true
  );
  return { doc: result.item.doc, key: result.item.key };
}

/**
 * Update the name, description or agent mark of an existing API key.
 *
 * Token type, role, and duration are immutable — revoke and recreate
 * to change them. Session-only.
 */
export async function updateApiKey(
  id: string,
  input: UpdateApiKeyPayload
): Promise<ApiKeyMeta> {
  const result = await fetcher<MutationResponse<ApiKeyMeta>>(
    `/api-keys/${id}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
    true
  );
  return result.item;
}

/**
 * Revoke (soft-delete) an API key.
 *
 * Sets `isActive = false`. The row is preserved for audit purposes.
 * Session-only. Caller expects void; we discard the response body.
 */
export async function revokeApiKey(id: string): Promise<void> {
  await fetcher<ActionResponse<{ id: string }>>(
    `/api-keys/${id}`,
    {
      method: "DELETE",
    },
    true
  );
}

/** The type of {@link apiKeyApi}. */
type ApiKeyApiType = {
  readonly fetchApiKeys: typeof fetchApiKeys;
  readonly createApiKey: typeof createApiKey;
  readonly updateApiKey: typeof updateApiKey;
  readonly revokeApiKey: typeof revokeApiKey;
};

export const apiKeyApi: ApiKeyApiType = {
  fetchApiKeys,
  createApiKey,
  updateApiKey,
  revokeApiKey,
} as const;
