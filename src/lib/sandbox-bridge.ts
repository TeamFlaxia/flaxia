import { canUsePostColors } from '../../shared/entitlements.ts';
import { stripPostColors } from '../../shared/post-colors.ts';
import type { Post } from '../../shared/types/post.ts';
import { isParentMessage, type SandboxMessage } from '../lib/bridge.js';
import { t } from '../lib/i18n.js';
import { registerModal } from './modal-state.js';

export interface SandboxBridgeOptions {
  iframe: HTMLIFrameElement;
  post: Post;
  onFreshRequest?: () => void;
}

export class SandboxBridge {
  private iframe: HTMLIFrameElement;
  private post: Post;
  private onFreshRequest?: () => void;
  private messageHandler: (event: MessageEvent) => void;
  private overlay?: HTMLElement;
  private toast?: HTMLElement;
  private overlayRegistration?: ReturnType<typeof registerModal>;

  constructor(options: SandboxBridgeOptions) {
    this.iframe = options.iframe;
    this.post = options.post;
    this.onFreshRequest = options.onFreshRequest;
    this.messageHandler = this.handleMessage.bind(this);

    // Start listening for messages
    window.addEventListener('message', this.messageHandler);
  }

  private handleMessage(event: MessageEvent): void {
    // Validate origin first
    const sandboxOrigin = import.meta.env.VITE_SANDBOX_ORIGIN || 'https://sandbox.flaxia.app';
    const allowedOrigins = [sandboxOrigin, 'https://sandbox.flaxia.app'];
    if (!allowedOrigins.includes(event.origin)) return;

    const data = event.data;
    if (!isParentMessage(data)) return;

    switch (data.type) {
      case 'REQUEST_FULLSCREEN':
        this.handleRequestFullscreen();
        break;
      case 'REQUEST_FRESH':
        this.handleRequestFresh();
        break;
      case 'POST_SCORE':
        this.handlePostScore(data.score, data.label);
        break;
      case 'REQUEST_COMPOSE':
        window.dispatchEvent(
          new CustomEvent('sandboxRequestCompose', {
            detail: { ...data, postId: this.post.id },
          }),
        );
        break;
    }
  }

  private handleRequestFullscreen(): void {
    this.showFullscreenOverlay();
  }

  private handleRequestFresh(): void {
    // Optimistic fresh - immediately call the handler
    this.onFreshRequest?.();

    // Send response to sandbox
    this.sendMessage({ type: 'FRESH_GRANTED' });
  }

  private handlePostScore(score: number, label: string): void {
    // Validate score
    if (typeof score !== 'number' || Number.isNaN(score)) return;

    this.showScoreToast(score, label);

    // Send response to sandbox
    this.sendMessage({ type: 'SCORE_SUBMITTED', score, label });
  }

  private showFullscreenOverlay(): void {
    // Remove existing overlay if any
    this.hideFullscreenOverlay();

    const overlay = document.createElement('div');
    overlay.className = 'fullscreen-overlay';

    const plainText = canUsePostColors({ badge_type: this.post.badge_type })
      ? stripPostColors(this.post.text)
      : this.post.text.replace(/\\\{/g, '{');
    const postText = plainText.length > 40 ? plainText.slice(0, 40) + '…' : plainText;

    overlay.innerHTML = `
      <div class="fullscreen-modal">
        <p class="fullscreen-message">${t('sandbox.fullscreen_request', { postText: this.escapeHtml(postText) })}</p>
        <div class="fullscreen-buttons">
          <button class="fullscreen-allow">${t('sandbox.allow')}</button>
          <button class="fullscreen-deny">${t('sandbox.deny')}</button>
        </div>
      </div>
    `;

    // Add event listeners
    const allowBtn = overlay.querySelector('.fullscreen-allow') as HTMLButtonElement;
    const denyBtn = overlay.querySelector('.fullscreen-deny') as HTMLButtonElement;

    allowBtn.addEventListener('click', () => {
      this.grantFullscreen();
    });

    denyBtn.addEventListener('click', () => {
      this.denyFullscreen();
    });

    // Close on overlay click
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        this.denyFullscreen();
      }
    });

    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.overlayRegistration = registerModal({ onEscape: () => this.denyFullscreen() });
  }

  private hideFullscreenOverlay(): void {
    if (this.overlay) {
      this.overlayRegistration?.unregister();
      this.overlayRegistration = undefined;
      this.overlay.remove();
      this.overlay = undefined;
    }
  }

  private grantFullscreen(): void {
    try {
      document.documentElement.requestFullscreen();
      this.sendMessage({ type: 'FULLSCREEN_GRANTED' });
    } catch (error) {
      console.error('Failed to request fullscreen:', error);
      this.sendMessage({ type: 'FULLSCREEN_DENIED' });
    }
    this.hideFullscreenOverlay();
  }

  private denyFullscreen(): void {
    this.sendMessage({ type: 'FULLSCREEN_DENIED' });
    this.hideFullscreenOverlay();
  }

  private showScoreToast(score: number, label: string): void {
    // Remove existing toast if any
    this.hideScoreToast();

    const toast = document.createElement('div');
    toast.className = 'score-toast';

    const formattedScore = Number(score).toLocaleString();

    const content = document.createElement('div');
    content.className = 'score-content';
    const labelEl = document.createElement('span');
    labelEl.className = 'score-label';
    labelEl.textContent = label;
    const valueEl = document.createElement('span');
    valueEl.className = 'score-value';
    valueEl.textContent = formattedScore;
    content.appendChild(labelEl);
    content.appendChild(valueEl);
    toast.appendChild(content);

    // Position toast relative to the iframe
    const iframeRect = this.iframe.getBoundingClientRect();
    toast.style.position = 'fixed';
    toast.style.top = `${iframeRect.top + 10}px`;
    toast.style.left = `${iframeRect.left + 10}px`;
    toast.style.zIndex = '1000';

    document.body.appendChild(toast);
    this.toast = toast;

    // Auto-hide after 3 seconds
    setTimeout(() => {
      this.hideScoreToast();
    }, 3000);
  }

  private hideScoreToast(): void {
    if (this.toast) {
      this.toast.remove();
      this.toast = undefined;
    }
  }

  private sendMessage(message: SandboxMessage): void {
    const sandboxOrigin = import.meta.env.VITE_SANDBOX_ORIGIN || 'https://sandbox.flaxia.app';
    this.iframe.contentWindow?.postMessage(message, sandboxOrigin);
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  public destroy(): void {
    window.removeEventListener('message', this.messageHandler);
    this.hideFullscreenOverlay();
    this.hideScoreToast();
  }
}

// Factory function for easier usage
export function useSandboxBridge(options: SandboxBridgeOptions): SandboxBridge {
  return new SandboxBridge(options);
}
