// Shared browser-side ads session for the timeline. Consent, the encrypted
// local profile and viewability learning all go through one instance so the
// profile is not opened by several cards at once. Nothing here leaves the
// device.

import type { Ad } from '../../../shared/types/post.ts';
import { AdsSession } from './session.js';

let sessionPromise: Promise<AdsSession> | null = null;

/** Lazily create and initialise the single timeline ads session. */
export function getTimelineAdsSession(): Promise<AdsSession> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const session = new AdsSession();
      await session.init();
      return session;
    })();
  }
  return sessionPromise;
}

/**
 * Feed a viewable impression (>=50% visible for >=1s in a foreground tab) into
 * the local profile. Consent is enforced inside `AdsSession`: with learning
 * unset or denied this only bumps the contextual counter.
 */
export async function noteViewableAd(ad: Ad): Promise<void> {
  try {
    const session = await getTimelineAdsSession();
    await session.recordViewText(ad.body_text || ad.id);
  } catch {
    // Learning is best-effort; ads still render without it.
  }
}

/** Reset the singleton (tests / sign-out). */
export function resetTimelineAdsSession(): void {
  sessionPromise = null;
}
