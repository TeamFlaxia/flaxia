<script lang="ts">
import { onDestroy, onMount, tick } from 'svelte';
import { canUsePostColors, maxMediaAttachmentsForUser } from '../../../shared/entitlements.ts';
import { stripPostColors } from '../../../shared/post-colors.ts';
import type { Post, PostVisibility, QuotedPost } from '../../../shared/types/post.ts';
import { maxMediaTotalBytesForUser, maxUploadBytesForUser } from '../../../shared/upload-limits.ts';
import { openStampPicker } from '../../components/StampPicker.ts';
import { formatDateTimeLabel, POLL_DEFAULT_DURATION_MS, presetIsoFromNow } from '../calendar.ts';
import {
  decodeDraftVisibility,
  encodeDraftVisibility,
  normalizeDraftVisibility,
} from '../composer/draft-visibility.ts';
import {
  buildPollData,
  canShrinkMedia,
  canSubmit,
  charMeter,
  fileExtension,
  isGameFile,
  MIN_SHRINK_BYTES,
  POST_CHAR_LIMIT,
  shrinkBudget,
  validatePollEndsAt,
  validateScheduledAt,
  validateSubmission,
} from '../composer/logic.ts';
import { mountMediaList } from '../composer/media-list.ts';
import { fetchMentionSuggestions, parseMentionToken } from '../composer/mention-suggest.ts';
import { submitPost } from '../composer/submit.ts';
import { createConfirmDialog as confirmDialog } from '../confirm-dialog.js';
import type { AttachPreviewHandle } from '../file-preview.ts';
import { checkImageSizeLimit, detectAttachKind, renderFilePreview } from '../file-preview.ts';
import { formatCount } from '../format.ts';
import { getLocale, t } from '../i18n.ts';
import { attachIcons, icon } from '../icons.ts';
import { nativeApiHref } from '../native-api.ts';
import { showToast } from '../toast.ts';
import { deleteVaultItem, deleteVaultItems, listVaultItems, newVaultItemId, saveVaultItem } from '../vault/items.ts';
import { getVaultKey, isVaultUnlocked, subscribeVault, tryDeviceUnlock } from '../vault/session.ts';
import DateTimePicker from './ui/DateTimePicker.svelte';
import Dropzone from './ui/Dropzone.svelte';

interface CurrentUser {
  username: string;
  display_name?: string;
  avatar_key?: string;
  badge_type?: string | null;
  id?: string;
}

interface Draft {
  id: string;
  text: string;
  savedAt: number;
  visibility: PostVisibility;
}

interface ScheduledPost {
  id: string;
  text: string;
  scheduled_at?: string | null;
}

interface Props {
  onPostCreated?: (post: Post) => void;
  currentUser?: CurrentUser | null;
  onDraftSaved?: () => void;
  quotedPost?: QuotedPost | null;
  initialText?: string;
}

let { onPostCreated, currentUser = null, onDraftSaved, quotedPost = null, initialText = '' }: Props = $props();
let user = $state(currentUser);

const SAVED_DRAFTS_KEY = 'flaxia.saved_drafts';
const AUTOSAVE_KEY = 'flaxia.post_autosave';

let root: HTMLDivElement;
let textarea: HTMLTextAreaElement;
let fileInput: HTMLInputElement;
let pollImageInput: HTMLInputElement;
let thumbnailInput: HTMLInputElement;
let filePreviewHost: HTMLDivElement;
let mediaListHost: HTMLDivElement;
let thumbnailImage: HTMLImageElement;

let text = $state(initialText);
let submitting = $state(false);
let errorText = $state('');
let vaultNotice = $state('');
let shrinkNotice = $state('');
let shrinking = $state(false);
let selectedFile = $state<File | null>(null);
let selectedMedia = $state<File[]>([]);
let selectedThumbnail = $state<File | null>(null);
let pollActive = $state(false);
let visibility = $state<PostVisibility>('public');
let pollQuestion = $state('');
let pollOptions = $state<string[]>(['', '']);
let pollDuration = $state('86400000');
let pollEndsAt = $state<string | null>(null);
let pollMin = $state(new Date().toISOString());
let pollImageFile = $state<File | null>(null);
let pollImagePreviewUrl = $state<string | null>(null);
let scheduledAt = $state<string | null>(null);
let schedulePanelOpen = $state(false);
let scheduleMin = $state(new Date().toISOString());
let scheduledPosts = $state<ScheduledPost[]>([]);
let scheduledLoading = $state(false);
let scheduledBusyId = $state<string | null>(null);
let savedDrafts = $state<Draft[]>([]);
let draftStorageMode = $state<'loading' | 'local' | 'vault' | 'locked'>('loading');
let draftsOpen = $state(false);
let attachMenuOpen = $state(false);
let visibilityMenuOpen = $state(false);
let mentionOpen = $state(false);
let mentionDropdown: HTMLDivElement;
let mentionItems = $state<Array<{ label: string; sub?: string; remote?: boolean }>>([]);
let mentionIndex = $state(0);
let mentionToken = 0;
let dragOver = $state(false);
let loadedDraftId: string | null = null;
let previewHandle: AttachPreviewHandle | null = null;
let mediaHandles: AttachPreviewHandle[] = [];
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let mentionTimer: ReturnType<typeof setTimeout> | null = null;
let vaultUnsubscribe: (() => void) | null = null;

const maxMedia = $derived(user ? maxMediaAttachmentsForUser(user as never) : 1);
const maxFileBytes = $derived(maxUploadBytesForUser(user as never));
const maxTotalBytes = $derived(maxMediaTotalBytesForUser(user as never));
const char = $derived(charMeter(text.length));
const canPost = $derived(canSubmit(text, quotedPost, submitting) && !shrinking);
const progress = $derived(char.ratio.toFixed(3));

onMount(() => {
  if (root) attachIcons(root);
  void initializeDrafts();
  restoreAutosave();
  vaultUnsubscribe = subscribeVault(() => void handleVaultChange());
  return () => {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    if (mentionTimer) clearTimeout(mentionTimer);
    vaultUnsubscribe?.();
    previewHandle?.destroy();
    mediaHandles.forEach((h) => {
      h.destroy();
    });
    if (pollImagePreviewUrl) URL.revokeObjectURL(pollImagePreviewUrl);
  };
});

function clearError(): void {
  errorText = '';
}

function showError(message: string): void {
  errorText = message;
}

function autosize(): void {
  if (!textarea || textarea.scrollHeight <= 0) return;
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(textarea.scrollHeight, 192)}px`;
}

function onTextInput(): void {
  text = textarea.value;
  autosize();
  scheduleAutosave();
  handleMentionInput();
}

function scheduleAutosave(): void {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => void saveAutosave(), 500);
}

function saveAutosave(): void {
  if (!text && !pollActive && !scheduledAt) return;
  const payload = encodeDraftVisibility({
    text,
    savedAt: Date.now(),
    poll: pollActive
      ? { question: pollQuestion, options: pollOptions, duration: pollDuration, endsAt: pollEndsAt ?? undefined }
      : undefined,
    scheduledAt: scheduledAt ?? undefined,
    visibility,
  });
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(payload));
  } catch {
    // best effort
  }
}

function restoreAutosave(): void {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return;
    const data = decodeDraftVisibility(JSON.parse(raw) as unknown);
    if (typeof data.text !== 'string' || !data.text || text || quotedPost) return;
    text = data.text;
    visibility = data.visibility;
    const poll = data.poll as
      | { question?: unknown; options?: unknown; duration?: unknown; endsAt?: unknown }
      | undefined;
    if (poll && Array.isArray(poll.options)) {
      pollActive = true;
      pollQuestion = typeof poll.question === 'string' ? poll.question : '';
      pollOptions = poll.options.filter((option): option is string => typeof option === 'string');
      if (pollOptions.length < 2) pollOptions = ['', ''];
      pollDuration = typeof poll.duration === 'string' ? poll.duration : '86400000';
      if (typeof poll.endsAt === 'string' && poll.endsAt) {
        pollEndsAt = poll.endsAt;
      } else {
        const duration = Number(pollDuration);
        pollEndsAt = presetIsoFromNow(Number.isFinite(duration) && duration > 0 ? duration : POLL_DEFAULT_DURATION_MS);
      }
      pollMin = new Date().toISOString();
    }
    if (typeof data.scheduledAt === 'string' && data.scheduledAt) {
      scheduledAt = data.scheduledAt;
      scheduleMin = new Date().toISOString();
    }
    queueMicrotask(autosize);
  } catch {
    // ignore corrupt autosave
  }
}

async function initializeDrafts(): Promise<void> {
  if (isVaultUnlocked() && getVaultKey()) {
    draftStorageMode = 'vault';
    vaultNotice = '';
    await loadDrafts();
    onDraftSaved?.();
    return;
  }
  draftStorageMode = 'local';
  try {
    const raw = localStorage.getItem(SAVED_DRAFTS_KEY);
    savedDrafts = raw
      ? (JSON.parse(raw) as unknown[])
          .map((item) => decodeDraftVisibility(item) as Draft)
          .filter((draft) => typeof draft.id === 'string' && typeof draft.text === 'string')
          .slice(0, 20)
      : [];
  } catch {
    savedDrafts = [];
  }
  onDraftSaved?.();
}

async function handleVaultChange(): Promise<void> {
  if (!getVaultKey()) {
    if (draftStorageMode === 'vault') {
      draftStorageMode = 'locked';
      savedDrafts = [];
      vaultNotice = t('composer.vault_unlock_required');
      onDraftSaved?.();
    }
    return;
  }
  if (draftStorageMode === 'locked' || draftStorageMode === 'local') {
    draftStorageMode = 'loading';
    vaultNotice = '';
    await initializeDrafts();
  }
}

async function loadDrafts(): Promise<void> {
  try {
    const items = await listVaultItems<Draft>('post_draft');
    savedDrafts = items
      .map((item) => decodeDraftVisibility(item.value) as Draft)
      .filter((draft) => typeof draft.id === 'string' && typeof draft.text === 'string')
      .slice(0, 20);
  } catch {
    savedDrafts = [];
  }
}

async function saveDraft(): Promise<void> {
  if (!text.trim()) return;
  const draft = encodeDraftVisibility({
    id: loadedDraftId ?? newVaultItemId(),
    text,
    savedAt: Date.now(),
    visibility,
  }) as Draft;
  try {
    if (draftStorageMode === 'vault' && getVaultKey()) {
      await saveVaultItem(draft.id, 'post_draft', draft);
    } else {
      const others = savedDrafts.filter((d) => d.id !== draft.id);
      localStorage.setItem(SAVED_DRAFTS_KEY, JSON.stringify([draft, ...others].slice(0, 20)));
    }
    savedDrafts = [draft, ...savedDrafts.filter((d) => d.id !== draft.id)].slice(0, 20);
    loadedDraftId = draft.id;
    onDraftSaved?.();
  } catch {
    vaultNotice = t('composer.vault_save_failed');
  }
}

async function deleteDraft(id: string): Promise<void> {
  try {
    if (draftStorageMode === 'vault' && getVaultKey()) await deleteVaultItem(id);
    else localStorage.setItem(SAVED_DRAFTS_KEY, JSON.stringify(savedDrafts.filter((d) => d.id !== id)));
    savedDrafts = savedDrafts.filter((d) => d.id !== id);
    onDraftSaved?.();
  } catch {
    // The draft stays visible; tell the user it was not deleted.
    showToast(t('composer.draft_delete_failed'), true);
  }
}

async function deleteAllDrafts(): Promise<void> {
  try {
    if (draftStorageMode === 'vault' && getVaultKey()) await deleteVaultItems('post_draft');
    else localStorage.removeItem(SAVED_DRAFTS_KEY);
    savedDrafts = [];
    onDraftSaved?.();
  } catch {
    showToast(t('composer.draft_delete_all_failed'), true);
  }
}

function loadDraft(draft: Draft): void {
  text = draft.text;
  visibility = normalizeDraftVisibility(draft.visibility);
  loadedDraftId = draft.id;
  draftsOpen = false;
  queueMicrotask(autosize);
}

async function unlockVault(): Promise<void> {
  try {
    await tryDeviceUnlock();
    if (isVaultUnlocked()) {
      vaultNotice = '';
      await initializeDrafts();
    }
  } catch {
    vaultNotice = t('composer.vault_unlock_required');
  }
}

function closeDrafts(): void {
  draftsOpen = false;
}

function togglePoll(): void {
  pollActive = !pollActive;
  if (pollActive) {
    pollMin = new Date().toISOString();
    if (!pollEndsAt) pollEndsAt = presetIsoFromNow(POLL_DEFAULT_DURATION_MS);
  } else {
    pollEndsAt = null;
    clearPollImage();
  }
  scheduleAutosave();
}

function clearPollImage(): void {
  if (pollImagePreviewUrl) URL.revokeObjectURL(pollImagePreviewUrl);
  pollImagePreviewUrl = null;
  pollImageFile = null;
  if (pollImageInput) pollImageInput.value = '';
}

async function onPollImagePicked(file: File | undefined): Promise<void> {
  if (!file) return;
  if (detectAttachKind(file) !== 'image') {
    showToast(t('poll.image_invalid_type'), true);
    clearPollImage();
    return;
  }
  const dimError = await checkImageSizeLimit(file);
  if (dimError) {
    showToast(dimError, true);
    clearPollImage();
    return;
  }
  if (file.size > maxFileBytes) {
    showToast(t('poll.image_too_large'), true);
    clearPollImage();
    return;
  }
  if (pollImagePreviewUrl) URL.revokeObjectURL(pollImagePreviewUrl);
  pollImageFile = file;
  pollImagePreviewUrl = window.URL.createObjectURL(file);
  scheduleAutosave();
}

async function toggleSchedulePanel(): Promise<void> {
  schedulePanelOpen = !schedulePanelOpen;
  if (schedulePanelOpen) {
    scheduleMin = new Date().toISOString();
    await loadScheduledPosts();
  }
}

async function loadScheduledPosts(): Promise<void> {
  scheduledLoading = true;
  try {
    const response = await fetch('/api/posts/scheduled', { credentials: 'include' });
    if (!response.ok) throw new Error('Failed to load scheduled posts');
    const data = (await response.json()) as { posts?: unknown };
    const list = Array.isArray(data.posts) ? data.posts : [];
    scheduledPosts = list
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id : '',
        text: typeof item.text === 'string' ? item.text : '',
        scheduled_at: typeof item.scheduled_at === 'string' ? item.scheduled_at : null,
      }))
      .filter((item) => item.id.length > 0);
  } catch (error) {
    console.error('Failed to load scheduled posts:', error);
    showToast(t('composer.scheduled_load_failed'), true);
  } finally {
    scheduledLoading = false;
  }
}

async function cancelScheduledPost(id: string): Promise<void> {
  if (scheduledBusyId) return;
  scheduledBusyId = id;
  try {
    const response = await fetch(`/api/posts/${id}`, { method: 'DELETE', credentials: 'include' });
    if (!response.ok) throw new Error('Failed to cancel scheduled post');
    showToast(t('composer.scheduled_cancelled'));
    await loadScheduledPosts();
  } catch (error) {
    console.error('Failed to cancel scheduled post:', error);
    showToast(t('composer.scheduled_cancel_failed'), true);
  } finally {
    scheduledBusyId = null;
  }
}

async function publishScheduledNow(id: string): Promise<void> {
  if (scheduledBusyId) return;
  scheduledBusyId = id;
  try {
    const response = await fetch(`/api/posts/${id}/publish-now`, {
      method: 'POST',
      credentials: 'include',
    });
    if (!response.ok) throw new Error('Failed to publish scheduled post');
    showToast(t('composer.scheduled_published_now'));
    await loadScheduledPosts();
  } catch (error) {
    console.error('Failed to publish scheduled post:', error);
    showToast(t('composer.scheduled_publish_failed'), true);
  } finally {
    scheduledBusyId = null;
  }
}

function formatScheduledTime(value: string | null | undefined): string {
  return value ? formatDateTimeLabel(value, getLocale()) : '';
}

function addPollOption(): void {
  if (pollOptions.length < 6) pollOptions = [...pollOptions, ''];
}

function removePollOption(index: number): void {
  if (pollOptions.length <= 2) return;
  pollOptions = pollOptions.filter((_, i) => i !== index);
}

function toggleAttachMenu(): void {
  attachMenuOpen = !attachMenuOpen;
  if (attachMenuOpen) {
    visibilityMenuOpen = false;
    queueMicrotask(() => {
      if (root) attachIcons(root);
    });
  }
}

function toggleVisibilityMenu(): void {
  visibilityMenuOpen = !visibilityMenuOpen;
  if (visibilityMenuOpen) {
    attachMenuOpen = false;
    queueMicrotask(() => {
      if (root) attachIcons(root);
    });
  }
}

function selectVisibility(next: PostVisibility): void {
  visibility = next;
  visibilityMenuOpen = false;
}

function onAttachClick(slot: string): void {
  const accepts: Record<string, string> = {
    image: 'image/*,video/*',
    audio: 'audio/*',
    game: '.zip,.swf,.html,.htm,.js,.wasm',
    document: '.pdf,.txt,.md',
  };
  fileInput.accept = accepts[slot] ?? accepts.image;
  fileInput.multiple = slot !== 'game';
  attachMenuOpen = false;
  fileInput.click();
}

function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/**
 * Offer to re-encode an over-limit video/audio file within `budget` bytes.
 * Returns the smaller file, or null when the user declines or it cannot fit.
 */
async function offerShrink(file: File, budget: number): Promise<File | null> {
  if (budget < MIN_SHRINK_BYTES) return null;
  if (!(await confirmDialog(t('composer.shrink_offer', { max: formatMegabytes(budget) })))) return null;
  shrinking = true;
  shrinkNotice = t('composer.shrink_progress', { percent: 0 });
  try {
    // ffmpeg is heavy: only load it when a file actually needs shrinking.
    const { shrinkMediaToFit } = await import('../composer/shrink-media.ts');
    const output = await shrinkMediaToFit(file, Math.floor(budget * 0.95), (ratio) => {
      const percent = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
      shrinkNotice = t('composer.shrink_progress', { percent });
    });
    shrinkNotice = '';
    showToast(t('composer.shrink_done', { size: formatMegabytes(output.size) }));
    return output;
  } catch (error) {
    console.error('Media shrink failed:', error);
    shrinkNotice = '';
    showToast(t('composer.shrink_failed'), true);
    return null;
  } finally {
    shrinking = false;
  }
}

async function onFilesPicked(files: File[]): Promise<void> {
  if (files.length === 0) return;
  const games = files.filter((file) => isGameFile(file.name));
  const media = files.filter((file) => !isGameFile(file.name));
  if (games.length > 0) {
    if (files.length > 1 || media.length > 0 || selectedMedia.length > 0) {
      showToast(t('composer.error_media_game_mix'), true);
      return;
    }
    await selectSingleFile(games[0]);
    return;
  }
  if (selectedFile) {
    showToast(t('composer.error_media_game_mix'), true);
    return;
  }
  for (const file of media) {
    const kind = detectAttachKind(file);
    if (!kind || !['image', 'audio', 'video', 'document'].includes(kind)) {
      showToast(t('composer.error_unsupported_type'), true);
      continue;
    }
    if (selectedMedia.length >= maxMedia) {
      showToast(t('composer.error_too_many_media', { max: maxMedia }), true);
      break;
    }
    const dimError = await checkImageSizeLimit(file);
    if (dimError) {
      showToast(dimError, true);
      continue;
    }
    const usedTotalBytes = selectedMedia.reduce((sum, f) => sum + f.size, 0);
    let candidate = file;
    if (
      (candidate.size > maxFileBytes || usedTotalBytes + candidate.size > maxTotalBytes) &&
      canShrinkMedia(candidate)
    ) {
      const shrunk = await offerShrink(candidate, shrinkBudget({ maxFileBytes, maxTotalBytes, usedTotalBytes }));
      if (shrunk) candidate = shrunk;
    }
    const total = usedTotalBytes + candidate.size;
    if (total > maxTotalBytes) {
      showToast(t('composer.error_total_too_large', { max: Math.floor(maxTotalBytes / (1024 * 1024)) }), true);
      break;
    }
    if (candidate.size > maxFileBytes) {
      showToast(t('composer.attach_over_size'), false);
      continue;
    }
    selectedMedia = [...selectedMedia, candidate];
  }
  renderMediaList();
}

async function selectSingleFile(file: File): Promise<void> {
  const allowed = [
    'image/gif',
    'image/png',
    'image/jpeg',
    'image/jpg',
    'audio/mpeg',
    'audio/wav',
    'audio/ogg',
    'audio/mp4',
    'audio/webm',
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'application/zip',
    'application/x-shockwave-flash',
    'application/javascript',
    'text/javascript',
    'application/wasm',
    'text/plain',
    'text/html',
  ];
  const name = file.name.toLowerCase();
  const valid =
    allowed.includes(file.type) ||
    name.endsWith('.swf') ||
    ['.js', '.wasm', '.zip', '.html', '.htm', '.rsp', '.mp4', '.webm', '.mov'].some((ext) => name.endsWith(ext));
  if (!valid) {
    clearFile();
    showToast(t('composer.error_unsupported_type'), true);
    return;
  }
  const dimError = await checkImageSizeLimit(file);
  if (dimError) {
    clearFile();
    showToast(dimError, true);
    return;
  }
  if (file.size > maxFileBytes) {
    clearFile();
    showToast(t('composer.attach_over_size'), false);
    return;
  }
  selectedFile = file;
  renderFilePreviewHost();
  queueMicrotask(() => {
    const isGame = ['.zip', '.html', '.htm', '.swf'].some((ext) => name.endsWith(ext));
    if (isGame) {
      // thumbnail section is rendered below; reveal via state
      showThumbnail = true;
    }
  });
}

let showThumbnail = $state(false);

function renderFilePreviewHost(): void {
  previewHandle?.destroy();
  previewHandle = null;
  filePreviewHost.replaceChildren();
  if (selectedFile && filePreviewHost) previewHandle = renderFilePreview(selectedFile, filePreviewHost);
}

function clearFile(): void {
  selectedFile = null;
  if (fileInput) fileInput.value = '';
  showThumbnail = false;
  clearThumbnail();
  renderFilePreviewHost();
  clearError();
}

function renderMediaList(): void {
  mediaHandles.forEach((h) => {
    h.destroy();
  });
  if (!mediaListHost) {
    mediaHandles = [];
    return;
  }
  mediaHandles = mountMediaList(mediaListHost, {
    files: selectedMedia,
    removeLabel: t('composer.remove_media'),
    onRemove: (index) => removeMedia(index),
  });
}

function removeMedia(index: number): void {
  selectedMedia = selectedMedia.filter((_, i) => i !== index);
  renderMediaList();
}

function clearThumbnail(): void {
  selectedThumbnail = null;
  if (thumbnailInput) thumbnailInput.value = '';
}

function onThumbnailPicked(file: File | undefined): void {
  if (!file) return;
  if (file.size > 1024 * 1024) {
    showToast(t('composer.error_thumbnail_size'), true);
    return;
  }
  const ext = fileExtension(file.name);
  if (!['jpg', 'jpeg', 'png', 'gif'].includes(ext)) {
    showToast(t('composer.error_thumbnail_type'), true);
    return;
  }
  selectedThumbnail = file;
  if (thumbnailImage) thumbnailImage.src = window.URL['createObjectURL'](file);
}

function openEmoji(target: HTMLElement): void {
  openStampPicker(target, {
    onSelect: (emoji: string) => {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const value = textarea.value;
      textarea.value = value.slice(0, start) + emoji + value.slice(end);
      textarea.selectionStart = textarea.selectionEnd = start + emoji.length;
      text = textarea.value;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.focus();
    },
  });
}

function handleMentionInput(): void {
  const token = parseMentionToken(text.slice(0, textarea.selectionStart));
  if (mentionTimer) clearTimeout(mentionTimer);
  if (!token) {
    mentionToken++;
    mentionOpen = false;
    return;
  }
  mentionTimer = setTimeout(async () => {
    const myToken = ++mentionToken;
    try {
      const found = await fetchMentionSuggestions(token, { emptyUserQuery: 'a' });
      if (myToken !== mentionToken) return;
      mentionItems = found.map((s) => ({
        label: s.value,
        // Remote rows previously showed the display name (or nothing) as the
        // subline; the unified shape carries the handle there, so map the
        // display name back when one exists.
        sub: s.kind === 'remote' ? (s.display.startsWith('@') ? undefined : s.display) : s.sub,
        remote: s.kind === 'remote',
      }));
      mentionIndex = 0;
      mentionOpen = mentionItems.length > 0;
      if (mentionOpen) {
        // The {#if} creates the list in the next DOM update; measuring now
        // would find no element and leave it overlapping the textarea.
        await tick();
        if (mentionOpen) positionMentionDropdown();
      }
    } catch {
      mentionOpen = false;
    }
  }, 200);
}

function positionMentionDropdown(): void {
  if (!textarea || !mentionDropdown) return;
  const origin = mentionDropdown.offsetParent;
  if (!(origin instanceof HTMLElement)) return;
  const taRect = textarea.getBoundingClientRect();
  const originRect = origin.getBoundingClientRect();
  mentionDropdown.style.left = `${taRect.left - originRect.left}px`;
  mentionDropdown.style.top = `${taRect.bottom - originRect.top + 4}px`;
}

function selectMention(index: number): void {
  const item = mentionItems[index];
  if (!item) return;
  const pos = textarea.selectionStart;
  const token = parseMentionToken(text.slice(0, pos));
  if (!token) return;
  const prefix = token.kind === 'tag' ? '#' : '@';
  const replacement = `${prefix}${item.label} `;
  textarea.value = text.slice(0, token.start) + replacement + text.slice(pos);
  text = textarea.value;
  mentionOpen = false;
  textarea.focus();
  scheduleAutosave();
}

function onTextareaKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canPost) {
    e.preventDefault();
    void submit();
    return;
  }
  if (!mentionOpen) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    mentionIndex = (mentionIndex + (e.key === 'ArrowDown' ? 1 : -1) + mentionItems.length) % mentionItems.length;
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    selectMention(mentionIndex);
  } else if (e.key === 'Escape') {
    mentionOpen = false;
  }
}

async function submit(): Promise<void> {
  if (submitting || shrinking) return;
  const value = text.trim();
  if (!value) return;
  const scheduleIssue = validateScheduledAt(scheduledAt);
  if (scheduleIssue) {
    showToast(t(scheduleIssue.key), true);
    return;
  }
  if (pollActive) {
    const pollEndIssue = validatePollEndsAt(pollEndsAt);
    if (pollEndIssue) {
      showToast(t(pollEndIssue.key), true);
      return;
    }
  }
  const issue = validateSubmission({
    selectedFile,
    selectedMedia,
    pollImage: pollActive ? pollImageFile : null,
    maxMediaAttachments: maxMedia,
    maxFileBytes,
    maxTotalBytes,
  });
  if (issue) {
    showToast(t(issue.key, 'max' in issue ? { max: issue.max } : undefined), true);
    return;
  }
  submitting = true;
  try {
    const poll = buildPollData({
      active: pollActive,
      question: pollQuestion,
      options: pollOptions,
      durationMs: Number(pollDuration),
      endsAt: pollEndsAt,
    });
    const post = await submitPost({
      text: value,
      selectedFile,
      selectedMedia,
      selectedThumbnail,
      poll,
      pollImage: pollActive ? pollImageFile : null,
      scheduledAt,
      quotedPostId: quotedPost?.id ?? undefined,
      visibility,
      onWarning: (message) => showToast(message, true),
    });
    const wasScheduled = post.status === 'scheduled';
    if (wasScheduled) showToast(t('composer.schedule_success'));
    resetComposerAfterSubmit();
    if (wasScheduled && schedulePanelOpen) await loadScheduledPosts();
    if (!wasScheduled) onPostCreated?.(post);
  } catch (error) {
    showToast(error instanceof Error ? error.message : t('composer.error_create_failed'), true);
  } finally {
    submitting = false;
  }
}

function resetComposerAfterSubmit(): void {
  text = '';
  if (textarea) textarea.value = '';
  autosize();
  clearFile();
  selectedMedia = [];
  renderMediaList();
  pollActive = false;
  pollQuestion = '';
  pollOptions = ['', ''];
  pollEndsAt = null;
  clearPollImage();
  scheduledAt = null;
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    // best effort
  }
  loadedDraftId = null;
}

export function setText(value: string): void {
  text = value;
  if (textarea) textarea.value = value;
  autosize();
  loadedDraftId = null;
  pollActive = false;
  pollEndsAt = null;
  clearPollImage();
  scheduledAt = null;
}

export function updateCurrentUser(next: CurrentUser | null): void {
  user = next;
}

export function focus(): void {
  textarea?.focus();
}

export function getSavedDrafts(): Draft[] {
  return [...savedDrafts];
}

export function deleteDraftPublic(id: string): void {
  void deleteDraft(id);
}

export function saveDraftPublic(): void {
  void saveDraft();
}

export function deleteAllDraftsPublic(): void {
  void deleteAllDrafts();
}
</script>

<Dropzone
  clickable={false}
  bind:isDragActive={dragOver}
  onDropAccepted={(files) => void onFilesPicked(files)}
>
<div
  bind:this={root}
  class="post-composer"
  class:post-composer--dragover={dragOver}
  data-meter-state={char.state}
  style="--fx-progress: {progress};"
>
  <div class="composer-body">
    <div class="composer-header">
      <div class="composer-avatar">
        {#if user?.avatar_key}
          <div class="composer-avatar-img" style="background-image: url({nativeApiHref(`/api/images/${user.avatar_key}`)})"></div>
        {:else}
          {Array.from(user?.username || '?')[0]?.toUpperCase() ?? '?'}
        {/if}
      </div>
      <textarea
        bind:this={textarea}
        class="composer-textarea"
        placeholder={t('composer.placeholder')}
        maxlength={POST_CHAR_LIMIT}
        value={text}
        oninput={onTextInput}
        onkeydown={onTextareaKeydown}
      ></textarea>
      {#if mentionOpen}
        <div bind:this={mentionDropdown} class="mention-dropdown" style="display:block;">
          {#each mentionItems as item, i (item.label)}
            <button type="button" class="mention-item" class:mention-item--active={i === mentionIndex} onclick={() => selectMention(i)}>
              <strong>{item.label}</strong>
              {#if item.sub}<span>{item.sub}</span>{/if}
            </button>
          {/each}
        </div>
      {/if}
    </div>

    <div class="composer-progress" aria-hidden="true"><span class="composer-progress-fill"></span></div>

    {#if dragOver}
      <div class="composer-file-dropzone" style="display:flex;">
        <span class="dropzone-text">{t('composer.file_hint')}</span>
      </div>
    {/if}

    {#if quotedPost}
      <div class="composer-quoted-post">
        <div class="quoted-post-body">
          <div class="quoted-post-author">@{quotedPost.username}</div>
          <div class="quoted-post-text">{quotedPost.text}</div>
        </div>
      </div>
    {/if}

    {#if errorText}
      <div class="composer-error">{errorText}</div>
    {/if}
    {#if shrinkNotice}
      <div class="composer-vault-notice" role="status">{shrinkNotice}</div>
    {/if}
    {#if vaultNotice}
      <div class="composer-vault-notice">
        {vaultNotice}
        {#if draftStorageMode === 'locked'}<button type="button" onclick={unlockVault}>{t('common.unlock')}</button>{/if}
      </div>
    {/if}

    <div class="composer-footer">
      <div class="composer-actions">
        <input bind:this={fileInput} type="file" class="composer-file-input" onchange={(e) => void onFilesPicked(Array.from(e.currentTarget.files ?? []))} />
        <div class="composer-attach-group">
          <button class="composer-file-button composer-attach-menu-toggle" type="button" title={t('composer.attach_button')} aria-expanded={attachMenuOpen} onclick={toggleAttachMenu}>
            <span class="composer-attach-glyph" aria-hidden="true">＋</span>
          </button>
          {#if attachMenuOpen}
            <div class="composer-attach-menu" style="display:block;">
              <button class="composer-file-button composer-file-button--image" type="button" onclick={() => onAttachClick('image')}><span class="action-icon" data-icon="image-video"></span>{t('composer.attach_image_video')}</button>
              <button class="composer-file-button composer-file-button--audio" type="button" onclick={() => onAttachClick('audio')}><span class="action-icon" data-icon="audio"></span>{t('composer.attach_audio')}</button>
              <button class="composer-file-button composer-file-button--game" type="button" onclick={() => onAttachClick('game')}><span class="action-icon" data-icon="game"></span>{t('composer.attach_game')}</button>
              <button class="composer-file-button composer-poll-button" type="button" onclick={togglePoll}><span class="action-icon" data-icon="poll"></span>{t('poll.toggle_button')}</button>
              <button class="composer-file-button composer-file-button--document" type="button" onclick={() => onAttachClick('document')}><span class="action-icon" data-icon="document"></span>{t('composer.attach_document')}</button>
            </div>
          {/if}
        </div>
        <div class="composer-visibility-group">
          <button
            class="composer-file-button composer-visibility-toggle"
            type="button"
            title={t('composer.visibility_label')}
            aria-label={t('composer.visibility_label')}
            aria-expanded={visibilityMenuOpen}
            onclick={toggleVisibilityMenu}
          >
            <span class="action-icon" data-icon="impressions"></span>
          </button>
          {#if visibilityMenuOpen}
            <div class="composer-attach-menu composer-visibility-menu" style="display:block;" role="menu">
              <button class="composer-file-button" class:selected={visibility === 'public'} type="button" role="menuitemradio" aria-checked={visibility === 'public'} onclick={() => selectVisibility('public')}>
                <span class="action-icon" data-icon="impressions"></span>{t('composer.visibility_public')}
                {#if visibility === 'public'}<span class="composer-visibility-check" aria-hidden="true">✓</span>{/if}
              </button>
              <button class="composer-file-button" class:selected={visibility === 'unlisted'} type="button" role="menuitemradio" aria-checked={visibility === 'unlisted'} onclick={() => selectVisibility('unlisted')}>
                <span class="action-icon" data-icon="eye-off"></span>{t('composer.visibility_unlisted')}
                {#if visibility === 'unlisted'}<span class="composer-visibility-check" aria-hidden="true">✓</span>{/if}
              </button>
              <button class="composer-file-button" class:selected={visibility === 'private'} type="button" role="menuitemradio" aria-checked={visibility === 'private'} onclick={() => selectVisibility('private')}>
                <span class="action-icon" data-icon="users"></span>{t('composer.visibility_followers')}
                {#if visibility === 'private'}<span class="composer-visibility-check" aria-hidden="true">✓</span>{/if}
              </button>
              <button class="composer-file-button" class:selected={visibility === 'direct'} type="button" role="menuitemradio" aria-checked={visibility === 'direct'} onclick={() => selectVisibility('direct')}>
                <span class="action-icon" data-icon="at-sign"></span>{t('composer.visibility_direct')}
                {#if visibility === 'direct'}<span class="composer-visibility-check" aria-hidden="true">✓</span>{/if}
              </button>
            </div>
          {/if}
        </div>
        <button
          class="composer-schedule-toggle"
          class:is-scheduled={Boolean(scheduledAt)}
          type="button"
          title={t('composer.schedule_button')}
          aria-label={t('composer.schedule_button')}
          aria-expanded={schedulePanelOpen}
          onclick={() => void toggleSchedulePanel()}
        >
          <span class="composer-schedule-glyph" aria-hidden="true">📅</span>
          <span class="composer-schedule-label">
            {scheduledAt ? formatScheduledTime(scheduledAt) : t('composer.schedule_button')}
          </span>
        </button>
        <button class="composer-emoji-button" type="button" title={t('composer.emoji_button')} onclick={(e) => { e.stopPropagation(); openEmoji(e.currentTarget); }}>
          <span class="action-icon" data-icon="emoji"></span>
        </button>
        <span class="composer-meter" data-state={char.state} data-empty={char.empty}>
          <span class="composer-char-count">{t('composer.char_count', { current: text.length, max: POST_CHAR_LIMIT })}</span>
        </span>
        <button class="composer-list-drafts" type="button" title={t('composer.list_drafts')} onclick={() => (draftsOpen = !draftsOpen)}>
          <span class="action-icon" data-icon="drafts"></span>
          <span class="composer-draft-count" hidden={savedDrafts.length === 0}>{savedDrafts.length}</span>
        </button>
        {#if draftsOpen}
          <div class="composer-drafts-dropdown" style="display:block;">
            <div class="drafts-dropdown-header">
              <span>{t('composer.list_drafts')}</span>
              <button type="button" onclick={() => void deleteAllDrafts()}>{t('composer.draft_delete_all')}</button>
            </div>
            {#if savedDrafts.length === 0}
              <div class="drafts-empty">{t('composer.no_drafts')}</div>
            {:else}
              {#each savedDrafts as draft (draft.id)}
                <div class="drafts-item">
                  <button type="button" class="drafts-item-text" onclick={() => loadDraft(draft)}>{draft.text}</button>
                  <button type="button" class="drafts-item-delete" onclick={() => void deleteDraft(draft.id)}>×</button>
                </div>
              {/each}
            {/if}
            <button type="button" class="drafts-save" onclick={() => void saveDraft()}>{t('composer.save_draft')}</button>
          </div>
        {/if}
      </div>
      <button class="composer-submit" type="button" disabled={!canPost} onclick={() => void submit()}>
        {submitting
          ? t('composer.posting')
          : scheduledAt
            ? t('composer.schedule_post_button')
            : t('composer.post_button')}
      </button>
    </div>

    {#if schedulePanelOpen}
      <div class="composer-schedule-panel" role="region" aria-label={t('composer.scheduled_list_label')}>
        <div class="composer-schedule-picker">
          <DateTimePicker
            inline
            label={t('composer.schedule_label')}
            value={scheduledAt}
            onChange={(iso) => {
              scheduledAt = iso;
              scheduleAutosave();
            }}
            min={scheduleMin}
            clearable
          />
        </div>
        <div class="composer-scheduled-list">
          <div class="scheduled-list-header">
            <span>{t('composer.scheduled_list_label')}</span>
            <button
              type="button"
              class="scheduled-list-refresh"
              disabled={scheduledLoading}
              onclick={() => void loadScheduledPosts()}
            >
              {t('composer.scheduled_refresh')}
            </button>
          </div>
          {#if scheduledLoading}
            <div class="scheduled-empty">{t('composer.scheduled_loading')}</div>
          {:else if scheduledPosts.length === 0}
            <div class="scheduled-empty">{t('composer.scheduled_empty')}</div>
          {:else}
            {#each scheduledPosts as item (item.id)}
              <div class="scheduled-item">
                <div class="scheduled-item-body">
                  <div class="scheduled-item-text">{item.text}</div>
                  <div class="scheduled-item-time">{formatScheduledTime(item.scheduled_at)}</div>
                </div>
                <div class="scheduled-item-actions">
                  <button
                    type="button"
                    class="scheduled-item-publish"
                    disabled={scheduledBusyId !== null}
                    onclick={() => void publishScheduledNow(item.id)}
                  >
                    {t('composer.scheduled_publish_now')}
                  </button>
                  <button
                    type="button"
                    class="scheduled-item-cancel"
                    disabled={scheduledBusyId !== null}
                    onclick={() => void cancelScheduledPost(item.id)}
                  >
                    {t('composer.scheduled_cancel')}
                  </button>
                </div>
              </div>
            {/each}
          {/if}
        </div>
      </div>
    {/if}

    {#if pollActive}
      <div class="composer-poll-section" style="display:block;">
        <div class="poll-form">
          <input type="text" class="poll-question-input" placeholder={t('poll.question_placeholder')} maxlength="100" bind:value={pollQuestion} />
          <div class="poll-options-list">
            {#each pollOptions as option, i (i)}
              <div class="poll-option-row">
                <input type="text" class="poll-option-input" bind:value={pollOptions[i]} />
                {#if pollOptions.length > 2}<button type="button" class="poll-option-remove" onclick={() => removePollOption(i)}>×</button>{/if}
              </div>
            {/each}
          </div>
          <div class="poll-duration-row poll-datetime-row">
            <span class="poll-duration-label">{t('poll.duration')}:</span>
            <div class="poll-datetime-picker">
              <DateTimePicker
                inline
                label={t('poll.ends_at_label')}
                value={pollEndsAt}
                onChange={(iso) => {
                  pollEndsAt = iso;
                  scheduleAutosave();
                }}
                min={pollMin}
                clearable={false}
              />
            </div>
          </div>
          <div class="poll-image-section">
            <span class="poll-image-label">{t('poll.image_label')}</span>
            <input
              bind:this={pollImageInput}
              type="file"
              class="poll-image-input"
              accept="image/*"
              onchange={(e) => void onPollImagePicked(e.currentTarget.files?.[0])}
            />
            <button class="poll-image-button" type="button" onclick={() => pollImageInput?.click()}>
              {pollImageFile ? t('poll.image_change') : t('poll.image_add')}
            </button>
            {#if pollImageFile}
              <div class="poll-image-preview">
                {#if pollImagePreviewUrl}
                  <img class="poll-image-thumb" src={pollImagePreviewUrl} alt={t('poll.image_alt')} />
                {/if}
                <span class="poll-image-name">{pollImageFile.name}</span>
                <button
                  class="poll-image-remove"
                  type="button"
                  aria-label={t('poll.image_remove')}
                  onclick={clearPollImage}
                >
                  ×
                </button>
              </div>
            {/if}
          </div>
          <button class="poll-add-option" type="button" onclick={addPollOption}>{t('poll.add_option')}</button>
        </div>
      </div>
    {/if}

    <div class="composer-file-preview" style="display:{selectedFile ? 'block' : 'none'};">
      <div bind:this={filePreviewHost} class="file-preview-host"></div>
    </div>

    <div class="composer-media-list" style="display:{selectedMedia.length > 0 ? 'block' : 'none'};">
      <div bind:this={mediaListHost} class="media-list-items"></div>
      <div class="media-list-meta">
        {t('composer.media_meta', { count: selectedMedia.length, max: maxMedia, size: formatCount(selectedMedia.reduce((s, f) => s + f.size, 0)) })}
      </div>
    </div>

    <div class="composer-thumbnail-section" style="display:{showThumbnail ? 'block' : 'none'};">
      <div class="thumbnail-header"><span>{t('composer.thumbnail_label')}</span></div>
      <div class="thumbnail-input-area">
        <input bind:this={thumbnailInput} type="file" class="composer-thumbnail-input" accept=".jpg,.jpeg,.png,.gif" onchange={(e) => onThumbnailPicked(e.currentTarget.files?.[0])} />
        <button class="thumbnail-button" type="button" onclick={() => thumbnailInput.click()}>{t('composer.thumbnail_button')}</button>
        <span class="thumbnail-hint">{t('composer.thumbnail_hint')}</span>
      </div>
      <div class="thumbnail-preview" style="display:{selectedThumbnail ? 'block' : 'none'};">
        <img bind:this={thumbnailImage} class="thumbnail-image" alt="" />
        <button class="thumbnail-remove" type="button" onclick={clearThumbnail}>×</button>
      </div>
    </div>
  </div>
</div>
</Dropzone>

<style>
  .composer-schedule-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 15rem;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 0.75rem;
    cursor: pointer;
    transition:
      background var(--duration-fast) var(--ease-standard),
      border-color var(--duration-fast) var(--ease-standard);
  }

  .composer-schedule-toggle:hover {
    background: var(--bg-hover);
    border-color: var(--border-strong);
  }

  .composer-schedule-toggle.is-scheduled {
    border-color: var(--accent);
    color: var(--text-primary);
  }

  .composer-schedule-glyph {
    font-size: 0.85rem;
    line-height: 1;
  }

  .composer-schedule-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .composer-schedule-panel {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 10px;
    margin-top: 8px;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-secondary);
  }

  .composer-schedule-picker,
  .composer-scheduled-list {
    min-width: 0;
  }

  .composer-scheduled-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .scheduled-list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
  }

  .scheduled-list-refresh {
    padding: 2px 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 0.7rem;
    cursor: pointer;
  }

  .scheduled-list-refresh:hover {
    background: var(--bg-hover);
  }

  .scheduled-empty {
    padding: 8px 0;
    color: var(--text-muted);
    font-size: 0.75rem;
  }

  .scheduled-item {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
  }

  .scheduled-item-text {
    max-height: 3.6em;
    overflow: hidden;
    color: var(--text-primary);
    font-size: 0.78rem;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .scheduled-item-time {
    margin-top: 2px;
    color: var(--text-muted);
    font-size: 0.7rem;
    font-variant-numeric: tabular-nums;
  }

  .scheduled-item-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .scheduled-item-publish,
  .scheduled-item-cancel {
    padding: 0.2rem 0.5rem;
    border-radius: var(--radius-sm);
    font-family: inherit;
    font-size: 0.7rem;
    cursor: pointer;
  }

  .scheduled-item-publish {
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }

  .scheduled-item-cancel {
    border: 1px solid var(--border);
    background: var(--bg-primary);
    color: var(--text-secondary);
  }

  .scheduled-item-publish:disabled,
  .scheduled-item-cancel:disabled,
  .scheduled-list-refresh:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .poll-datetime-row {
    flex-direction: column;
    align-items: stretch;
    gap: 0.35rem;
  }

  .poll-datetime-picker {
    width: 100%;
    min-width: 0;
  }

  .poll-image-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 4px;
  }

  .poll-image-label {
    color: var(--text-muted);
    font-family: var(--font-sans);
    font-size: 0.78rem;
  }

  .poll-image-input {
    display: none;
  }

  .poll-image-button {
    align-self: flex-start;
    padding: 0.35rem 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 0.78rem;
    cursor: pointer;
  }

  .poll-image-button:hover {
    background: var(--bg-hover);
    border-color: var(--border-strong);
  }

  .poll-image-preview {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
  }

  .poll-image-thumb {
    width: 64px;
    height: 48px;
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    object-fit: cover;
  }

  .poll-image-name {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    color: var(--text-secondary);
    font-size: 0.75rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .poll-image-remove {
    width: 1.6rem;
    height: 1.6rem;
    flex-shrink: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    color: var(--text-muted);
    cursor: pointer;
  }

  .poll-image-remove:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  @media (max-width: 640px) {
    .composer-schedule-panel {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
