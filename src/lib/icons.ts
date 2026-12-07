import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowLeftRight,
  AtSign,
  BarChart3,
  Bell,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleHelp,
  Copy,
  createElement,
  Download,
  Eye,
  EyeOff,
  FileText,
  Flag,
  FlaskConical,
  Forward,
  Gamepad2,
  Hash,
  Home,
  type IconNode,
  ImagePlus,
  Inbox,
  Key,
  Leaf,
  Lock,
  Mail,
  MailOpen,
  Map as MapIcon,
  Maximize,
  Megaphone,
  MessageCircle,
  Monitor,
  MoreHorizontal,
  Music2,
  Paperclip,
  Pencil,
  PenLine,
  Quote,
  RefreshCw,
  Repeat2,
  Reply,
  Save,
  Search,
  Send,
  Settings,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Smile,
  SmilePlus,
  Star,
  StickyNote,
  Terminal,
  Trash2,
  Upload,
  User,
  Users,
  X,
} from 'lucide';

export type IconName =
  | 'fresh'
  | 'bookmark'
  | 'reply'
  | 'reload'
  | 'share'
  | 'quote'
  | 'impressions'
  | 'attach'
  | 'poll'
  | 'emoji'
  | 'save'
  | 'drafts'
  | 'close'
  | 'copy'
  | 'send'
  | 'smile-plus'
  | 'image-video'
  | 'audio'
  | 'document'
  | 'game'
  | 'home'
  | 'search'
  | 'key'
  | 'bell'
  | 'user'
  | 'settings'
  | 'explore'
  | 'arcade'
  | 'maps'
  | 'notifications'
  | 'profile'
  | 'maximize'
  | 'flag'
  | 'warning'
  | 'edit'
  | 'download'
  | 'monitor'
  | 'smartphone'
  | 'terminal'
  | 'chevron-up'
  | 'chevron-down'
  | 'users'
  | 'megaphone'
  | 'at-sign'
  | 'eye-off'
  | 'mail'
  | 'inbox'
  | 'archive'
  | 'trash'
  | 'star'
  | 'paperclip'
  | 'arrow-left'
  | 'reply-arrow'
  | 'forward'
  | 'more'
  | 'shield'
  | 'lock'
  | 'compose'
  | 'refresh'
  | 'sliders'
  | 'experimental'
  | 'check'
  | 'translate'
  | 'mail-open'
  | 'hash'
  | 'help'
  | 'guide'
  | 'chevron-right';

const ICON_NODES: Record<IconName, IconNode> = {
  fresh: Leaf,
  bookmark: Bookmark,
  reply: MessageCircle,
  reload: Repeat2,
  share: Share2,
  quote: Quote,
  impressions: Eye,
  attach: Upload,
  poll: BarChart3,
  emoji: Smile,
  save: Save,
  drafts: StickyNote,
  close: X,
  copy: Copy,
  send: Send,
  'smile-plus': SmilePlus,
  'image-video': ImagePlus,
  audio: Music2,
  document: FileText,
  game: Gamepad2,
  home: Home,
  search: Search,
  key: Key,
  bell: Bell,
  user: User,
  settings: Settings,
  explore: Search,
  arcade: Gamepad2,
  maps: MapIcon,
  notifications: Bell,
  profile: User,
  maximize: Maximize,
  flag: Flag,
  warning: AlertTriangle,
  edit: Pencil,
  download: Download,
  monitor: Monitor,
  smartphone: Smartphone,
  terminal: Terminal,
  'chevron-up': ChevronUp,
  'chevron-down': ChevronDown,
  users: Users,
  megaphone: Megaphone,
  'at-sign': AtSign,
  'eye-off': EyeOff,
  mail: Mail,
  inbox: Inbox,
  archive: Archive,
  trash: Trash2,
  star: Star,
  paperclip: Paperclip,
  'arrow-left': ArrowLeft,
  'reply-arrow': Reply,
  forward: Forward,
  more: MoreHorizontal,
  shield: ShieldCheck,
  lock: Lock,
  compose: PenLine,
  refresh: RefreshCw,
  sliders: SlidersHorizontal,
  experimental: FlaskConical,
  check: Check,
  translate: ArrowLeftRight,
  'mail-open': MailOpen,
  hash: Hash,
  help: CircleHelp,
  guide: BookOpen,
  'chevron-right': ChevronRight,
};

export function icon(name: IconName, attrs: Record<string, string> = {}): SVGElement {
  const el = createElement(ICON_NODES[name]);
  el.setAttribute('aria-hidden', 'true');
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

const SVG_DEFAULT_ATTRS: Record<string, string> = {
  xmlns: 'http://www.w3.org/2000/svg',
  width: '24',
  height: '24',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
};

function escapeSvgAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function serializeSvgAttrs(attrs: Record<string, unknown>): string {
  return Object.entries(attrs)
    .map(([key, value]) => ` ${key}="${escapeSvgAttr(String(value))}"`)
    .join('');
}

/**
 * SSR-safe counterpart of {@link icon}. Lucide's `createElement` needs a DOM,
 * so server rendering builds the same markup as a string. Keep both paths in
 * sync — hydration compares the emitted HTML byte for byte.
 */
export function iconMarkup(name: IconName, attrs: Record<string, string> = {}): string {
  const all: Record<string, unknown> = { ...SVG_DEFAULT_ATTRS };
  for (const [key, value] of Object.entries(attrs)) all[key] = value;
  all['aria-hidden'] = 'true';
  const children = ICON_NODES[name]
    .map(([tag, childAttrs]) => `<${tag}${serializeSvgAttrs(childAttrs as Record<string, unknown>)}/>`)
    .join('');
  return `<svg${serializeSvgAttrs(all)}>${children}</svg>`;
}

/**
 * Replaces `[data-icon="<name>"]` placeholder elements inside root with the
 * corresponding Lucide SVG. Used for `innerHTML`-based templates.
 */
export function attachIcons(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    if (el.childNodes.length > 0) return;
    const name = (el.getAttribute('data-icon') || '') as IconName;
    if (!(name in ICON_NODES)) return;
    el.appendChild(createElement(ICON_NODES[name]));
  });
}
