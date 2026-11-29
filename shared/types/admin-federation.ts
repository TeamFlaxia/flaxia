/** Response of POST /api/admin/federation/force-scan. */
export interface ForceFederationScanResponse {
  success: true;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  ranking: {
    nodes: number;
    edges: number;
    updatedAt: string;
  };
  discovery: {
    instances: number;
    fetched: number;
    stored: number;
    inserted: number;
    refreshed: number;
    skipped: number;
    errors: number;
  };
  topActors: Array<{
    actorId: string;
    domain: string | null;
    rank: number;
  }>;
}
