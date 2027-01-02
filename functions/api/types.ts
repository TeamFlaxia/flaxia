import type { PostVisibility } from '../../shared/types/post.ts';
import type { User } from '../lib/auth';
import type { DbStatement } from '../lib/ports/index.ts';

export type Bindings = {
  DB: D1Database;
  DB_TEST: D1Database;
  BUCKET: R2Bucket;
  CACHE: KVNamespace;
  SANDBOX_ORIGIN: string;
  BASE_URL: string;
  /** Deployment environment. 'test' enables the /api/test/* helper routes. */
  ENVIRONMENT?: string;
  ADMIN_USERNAMES: string;
  AP_DELIVERY_QUEUE: Queue;
  CROWD_ORCHESTRATOR_URL: string;
  CROWD_API_KEY: string;
  /** Secret for signed Crowd scan-file tickets. */
  CROWD_WEBHOOK_SECRET?: string;
  /** Crowd's WEBHOOK_SIGNING_SECRET, used to verify X-Flaxia-* headers. */
  CROWD_WEBHOOK_SIGNING_SECRET?: string;
  /** Comma-separated page origins permitted to fetch signed Crowd scan-file responses. */
  CROWD_NODE_ORIGINS: string;
  /** Enable R2-backed file references for scans after Crowd and nodes are deployed. */
  CROWD_SCAN_FILE_SOURCES: string;
  MAPS_STYLE_URL?: string;
  /** HTTPS URL of the ClamAV WASM image used by the browser container. */
  FILE_SCAN_CLAMAV_IMAGE?: string;
  /** Optional HTTPS URL of the video keyframe pHash WASM image. */
  FILE_SCAN_VIDEO_PHASH_IMAGE?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  CF_ACCESS_AUD: string;
  CF_TEAM_DOMAIN: string;
  CROWD_ORCHESTRATOR?: Fetcher;
  AUTH_SERVICE?: Fetcher;
  AUTH_AUTHORITY_MODE?: string;
  MAIL_SERVICE?: Fetcher;
  MAIL_INTERNAL_SECRET?: string;
  MAIL_DOMAIN?: string;
  /** Wisp proxy ticket signing secret (shared with flaxia-wisp). */
  WISP_TICKET_SECRET?: string;
  WISP_URL?: string;
  WISP_LLM_URL?: string;
  /** Login UI origin. Override for local development. */
  AUTH_UI_ORIGIN?: string;
  NOTIFICATION_STREAM?: DurableObjectNamespace;
  MULTIPLAYER_ROOM?: DurableObjectNamespace;
  MATCHMAKER?: DurableObjectNamespace;
  FCM_SERVER_KEY?: string;
  VECTORIZE?: Vectorize;
  /** Enable the Common Crawl lexical web index in search v2. */
  WEB_INDEX_ENABLED?: string;
  /** GitHub App credentials used only by the public bug-report endpoint. */
  GITHUB_APP_ID?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
};

export type Variables = {
  user: User | null;
};

/**
 * The single API-boundary accessor for the platform database. Keeping the
 * binding lookup here (an allowed adapter boundary) lets feature routes stay
 * free of Cloudflare-specific expressions; see the architecture ratchet.
 */
export function dbFromContext(c: { env: Bindings }): D1Database {
  return c.env.DB;
}

/**
 * The same boundary accessor for routes that need the whole binding set
 * (e.g. the AP delivery queue), so feature modules avoid platform expressions.
 */
export function bindingsFromContext(c: { env: Bindings }): Bindings {
  return c.env;
}

/**
 * Batch platform-neutral prepared statements through the boundary. The
 * statements originate from `dbFromContext` / `Db.prepare`, so the runtime
 * shape is the binding's own prepared statement.
 */
export function batchFromContext(
  c: { env: Bindings },
  statements: readonly DbStatement[],
): ReturnType<Bindings['DB']['batch']> {
  return c.env.DB.batch(statements as unknown as D1PreparedStatement[]);
}

/**
 * Body shape of an SRP re-authentication proof: the output of
 * `/api/auth/reauth/start` plus the client's `A` and `M1`. The password itself
 * never appears in a request body — see docs/e2ee.md.
 */
export type SrpProofBody = {
  challenge_id?: string;
  A?: string;
  M1?: string;
};

export type PostRow = {
  id: string;
  user_id: string;
  username: string;
  display_name?: string | null;
  avatar_key?: string | null;
  badge_type?: string | null;
  name_color?: string | null;
  equipped_title_id?: string | null;
  title_name?: string | null;
  title_name_ja?: string | null;
  title_icon?: string | null;
  text: string;
  hashtags: string;
  mentions: string;
  gif_key: string | null;
  payload_key: string | null;
  swf_key: string | null;
  thumbnail_key: string | null;
  game_description?: string | null;
  game_title?: string | null;
  parent_id: string | null;
  root_id: string | null;
  depth: number;
  fresh_count: number;
  reload_count: number;
  bookmark_count: number;
  reply_count: number;
  impressions: number;
  status: string;
  hidden: number;
  visibility?: PostVisibility;
  author_language?: string | null;
  actor_id: string | null;
  /** Selected by the feed/thread queries so the server can hydrate the Note. */
  ap_object_id?: string | null;
  /** Set when `text` was hydrated into the full Note for this response only. */
  remote_text_complete?: boolean;
  created_at: string;
  scheduled_at?: string | null;
  edited_at?: string | null;
  quoted_post_id?: string | null;
  quoted_post?: Record<string, unknown> | null;
  is_freshed?: boolean;
  is_reloaded?: boolean;
  is_bookmarked?: boolean;
  reactions?: Array<{ emoji: string; count: number; reacted: boolean }>;
  attachments?: Array<{ r2_key: string; kind: 'image' | 'audio' | 'video'; position: number }>;
  poll?: {
    id: string;
    question: string;
    multipleChoice: boolean;
    endsAt?: string | null;
    imageKey?: string | null;
    ended_notified?: number;
    expired: boolean;
    options: Array<{ id: string; label: string; votes_count?: number }>;
    userVote: string | null;
  };
};

export type PollRow = {
  id: string;
  post_id: string;
  question: string;
  multiple_choice: number;
  ends_at: string | null;
  ended_notified: number;
  image_key: string | null;
};

export type PollOptionRow = {
  id: string;
  poll_id: string;
  label: string;
  votes_count: number;
};

export type WebfingerData = {
  links?: Array<{ rel: string; href?: string; type?: string }>;
};

export type ActorData = {
  inbox?: string;
  publicKey?: { publicKeyPem?: string };
};
