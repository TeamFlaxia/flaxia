/** Typed client for the admin "force federation scan" action. */
import type { ForceFederationScanResponse } from '../../../shared/types/admin-federation.ts';

export type ForceFederationScanResult =
  | { ok: true; data: ForceFederationScanResponse }
  | { ok: false; status: number; error: string };

export async function forceFederationScan(fetchFn: typeof fetch = fetch): Promise<ForceFederationScanResult> {
  const response = await fetchFn('/api/admin/federation/force-scan', {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
  });
  const payload = (await response.json().catch(() => null)) as
    | (ForceFederationScanResponse & { error?: string })
    | null;
  if (!response.ok || !payload?.success) {
    return { ok: false, status: response.status, error: payload?.error ?? `HTTP ${response.status}` };
  }
  return { ok: true, data: payload };
}
