import type { MediaCue } from '../post-cues.ts';

export type ReportCategory =
  | 'spam'
  | 'harassment'
  | 'inappropriate'
  | 'misinformation'
  | 'other'
  | 'hate_speech'
  | 'copyright'
  | 'csam'
  | 'malware'
  | 'privacy'
  | 'nsfw_untagged';

export type NotificationType = 'fresh' | 'reported' | 'warned' | 'hidden';

export interface QuotedPost {
  id: string;
  user_id: string;
  username: string;
  display_name?: string | null;
  avatar_key?: string | null;
  avatar_url?: string | null;
  actor_id?: string | null;
  is_remote?: boolean;
  /** ActivityPub object URL of an imported Note; used for on-demand client fetch. */
  ap_object_id?: string | null;
  /** True when the API already replaced the stored preview with the full Note. */
  remote_text_complete?: boolean;
  /** Internal remote profile path (`/@domain/user`) for federated authors. */
  profile_path?: string | null;
  visibility?: PostVisibility;
  badge_type?: string | null;
  name_color?: string | null;
  equipped_title_id?: string | null;
  title_name?: string | null;
  title_name_ja?: string | null;
  title_description?: string | null;
  title_description_ja?: string | null;
  title_icon?: string | null;
  text: string;
  hashtags: string;
  mentions?: string;
  gif_key?: string | null;
  payload_key?: string | null;
  swf_key?: string | null;
  thumbnail_key?: string | null;
  attachments?: PostAttachment[];
  parent_id?: string | null;
  root_id?: string | null;
  created_at: string;
}

export type MediaAttachmentKind = 'image' | 'audio' | 'video' | 'document';

/** `private` is the followers-only audience; `direct` is mentioned-only. */
export type PostVisibility = 'public' | 'unlisted' | 'private' | 'direct';

/** One media file attached to a post (multi-media attachments, max 4; 32 for Flaxia+). */
export interface PostAttachment {
  r2_key: string;
  kind: MediaAttachmentKind;
  position: number;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  reacted: boolean;
  stamp_url?: string;
}

export interface Post {
  ai_indexed?: boolean; // The current post text has been embedded and stored.
  id: string;
  user_id: string;
  username: string;
  display_name?: string;
  avatar_key?: string;
  avatar_url?: string | null;
  actor_id?: string | null;
  is_remote?: boolean;
  /** ActivityPub object URL of an imported Note; used for on-demand client fetch. */
  ap_object_id?: string | null;
  /** True when the API already replaced the stored preview with the full Note. */
  remote_text_complete?: boolean;
  /** Internal remote profile path (`/@domain/user`) for federated authors. */
  profile_path?: string | null;
  visibility?: PostVisibility;
  badge_type?: string | null;
  name_color?: string | null;
  equipped_title_id?: string | null;
  title_name?: string | null;
  title_name_ja?: string | null;
  title_description?: string | null;
  title_description_ja?: string | null;
  title_icon?: string | null;
  text: string;
  hashtags: string;
  mentions?: string;
  game_title?: string | null; // HTML <title> extracted from the game archive
  gif_key?: string; // Stores all image formats (GIF, PNG, JPG), not just GIFs
  payload_key?: string; // Stores ZIP files for HTML execution
  swf_key?: string; // Stores SWF files for Flash execution
  thumbnail_key?: string; // Stores thumbnail image for ZIP/SWF posts
  attachments?: PostAttachment[]; // Multiple image/audio/video attachments
  fresh_count: number;
  reload_count: number;
  bookmark_count: number;
  reply_count: number;
  impressions: number;
  parent_id?: string;
  root_id?: string;
  depth: number;
  status: string;
  hidden: number;
  created_at: string;
  edited_at?: string;
  author_language?: string;
  quoted_post_id?: string;
  quoted_post?: QuotedPost | null;
  is_freshed?: boolean; // Whether current user has freshed this post
  is_reloaded?: boolean; // Whether current user has reloaded this post
  is_bookmarked?: boolean; // Whether current user has bookmarked this post
  reactions?: ReactionSummary[]; // Emoji reactions summary for this post
  poll?: {
    id: string;
    question: string;
    multipleChoice: boolean;
    endsAt?: string | null;
    options: Array<{ id: string; label: string; votes_count: number }>;
    userVote: string | null;
    expired?: boolean;
  };
}

export enum PostCardMode {
  PREVIEW = 'preview',
  EXECUTING = 'executing',
}

export interface PostCardProps {
  post: Post;
  sandboxOrigin: string;
  initialMode?: PostCardMode;
  currentUser?: {
    username: string;
    id: string;
    display_name?: string;
    avatar_key?: string;
    badge_type?: string | null;
  } | null;
  onDelete?: (postId: string) => void;
  disableReply?: boolean;
  disableReplyComposer?: boolean;
  depth?: number;
  postIndex?: number;
  enablePostRefs?: boolean;
  disableNavigation?: boolean;
  stripLeadingPostRef?: boolean;
  showPinOption?: boolean;
  pinned?: boolean;
  onTogglePin?: (postId: string) => void;
  /** Notified after the inline reply composer submits successfully. */
  onReplyCreated?: (reply: Post) => void;
}

export interface PostHeaderProps {
  username: string;
  display_name?: string;
  avatar_key?: string;
  avatar_url?: string | null;
  /** Remote actor URL; when set, the profile link opens it in a new tab. */
  profile_url?: string | null;
  /** Preferred internal path to the author's profile (`/@domain/user`). */
  profile_path?: string | null;
  badge_type?: string | null;
  name_color?: string | null;
  equipped_title_id?: string | null;
  title_name?: string | null;
  title_name_ja?: string | null;
  title_description?: string | null;
  title_description_ja?: string | null;
  title_icon?: string | null;
  createdAt: string;
  editedAt?: string;
}

export interface PostTextProps {
  text: string;
  mentions?: string;
  enablePostRefs?: boolean;
  authorId?: string;
  /** Author's current badge; text colors are a Flaxia+ entitlement. */
  badgeType?: string | null;
  /** Imported Fediverse posts fold after 200 characters; local posts never fold. */
  foldRemote?: boolean;
  /** Used to dedupe the browser-only full-text fetch across remounts. */
  postId?: string;
  /** Object URL of the remote Note, fetched by the browser only on expand. */
  apObjectId?: string | null;
  /** Server supplied the full Note already; never fetch it in the browser. */
  remoteTextComplete?: boolean;
}

export interface PostStageProps {
  post: Post;
  mode: PostCardMode;
  sandboxOrigin: string;
  versionId?: string;
  onModeChange: (mode: PostCardMode) => void;
}

export interface GifPreviewProps {
  gifKey?: string;
  postId: string;
  isThumbnail?: boolean;
  src?: string;
  // Force the preview into a 16:9 box so it can be reserved before the image
  // loads. `fit` chooses between filling (crop) and letterboxing.
  ratio?: '16:9';
  fit?: 'cover' | 'contain';
  /** All image attachment keys of the post, for lightbox prev/next navigation. */
  gallery?: string[];
  /** Index of this image inside `gallery`. */
  galleryIndex?: number;
  /** Set by the data-saver tap-to-load placeholder once the user tapped. */
  dataSaverConfirmed?: boolean;
  /** Timed comments parsed from the post body (media cues), for the player overlay. */
  cues?: MediaCue[];
}

export interface SandboxFrameProps {
  postId: string;
  sandboxOrigin: string;
  versionId?: string;
}

export interface PostActionsProps {
  postId: string;
  freshCount: number;
  reloadCount: number;
  bookmarkCount: number;
  replyCount: number;
  impressions: number;
  isFreshed: boolean;
  isReloaded: boolean;
  isBookmarked: boolean;
  reactions: ReactionSummary[];
  depth: number;
  onFreshToggle: () => void;
  onReloadToggle: () => void;
  onBookmarkToggle: () => void;
  onReplyToggle: () => void;
  onShare?: () => void;
  onQuote?: () => void;
  onReactionToggle: (emoji: string) => void;
}

export interface TimelineProps {
  sandboxOrigin: string;
  currentUser?: {
    username: string;
    id: string;
    display_name?: string;
    avatar_key?: string;
    badge_type?: string | null;
  } | null;
  /** Svelte-owned mount point for the inline composer; legacy path creates its own. */
  composerHost?: HTMLElement | null;
}

export interface TimelineState {
  mode: 'following' | 'foryou' | 'global';
  hashtag: string;
  posts: TimelineItem[];
  ads: Ad[];
  everyN: number;
  cursor?: string;
  loading: boolean;
  hasMore: boolean;
  error: string | null;
  retryCount: number;
  maxRetries: number;
}

export interface Ad {
  id: string;
  ad_type: 'self_hosted' | 'admax';
  body_text: string;
  payload_key: string | null;
  payload_type: 'zip' | 'swf' | 'gif' | 'image' | null;
  thumbnail_key?: string;
  click_url: string | null;
  script_url?: string;
  impressions: number;
  clicks: number;
}

export interface AdminAd {
  id: string;
  title: string;
  ad_type: 'self_hosted' | 'admax';
  body_text: string;
  click_url: string | null;
  payload_key: string | null;
  payload_type: 'zip' | 'swf' | 'gif' | 'image' | null;
  thumbnail_key?: string;
  script_url?: string;
  impressions: number;
  clicks: number;
  active: number;
  created_at: string;
  ctr?: number;
  interaction_count?: number;
}

export type TimelineItem = Post | Ad;

export function isAd(item: TimelineItem): item is Ad {
  return 'payload_type' in item;
}
