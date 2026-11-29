/** Typed client for the admin "clear federated timeline" action. */
import type { ClearFederationResponse } from '../../../shared/types/admin-federation.ts';

export type ClearFederationResult =
  | { ok: true; data: ClearFederationResponse }
  | { ok: false; status: number; error: string };

export async function clearFederation(fetchFn: typeof fetch = fetch): Promise<ClearFederationResult> {
  const response = await fetchFn('/api/admin/federation/clear', {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
  });
  const payload = (await response.json().catch(() => null)) as (ClearFederationResponse & { error?: string }) | null;
  if (!response.ok || !payload?.success) {
    return { ok: false, status: response.status, error: payload?.error ?? `HTTP ${response.status}` };
  }
  return { ok: true, data: payload };
}
