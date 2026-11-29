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

/** Response of POST /api/admin/federation/clear. */
export interface ClearFederationResponse {
  success: true;
  /** Pool-origin posts (marked by ap_pool_metrics) deleted in this call. */
  postsRemoved: number;
  metricsRemoved: number;
  languageRemoved: number;
  attachmentsRemoved: number;
  /** Local replies/quotes whose FK was nulled so the post delete was safe. */
  referencesDetached: number;
  /** All short-lived discovery locks/cooldowns were reset. */
  locksRemoved: number;
  /** Inbox-delivered remote posts deliberately kept (not pool content). */
  remotePostsKept: number;
  /** Remaining pool posts when the per-call cap was reached; call again. */
  poolPostsRemaining: number;
  /**
   * With no pool metrics left, /api/federated/posts serves published remote
   * posts newest-first while any remain ('chronological-fallback'); otherwise
   * the tab is empty until discovery writes metrics again.
   */
  feedBehavior: 'chronological-fallback' | 'empty-until-discovery';
}
