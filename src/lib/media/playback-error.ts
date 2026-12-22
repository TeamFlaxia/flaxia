import { t } from '../i18n.ts';

/**
 * User-facing reason for a media element error. The element only exposes a
 * numeric MediaError code, so turn it into something the viewer can act on
 * instead of a generic "failed to load".
 */
export function describeMediaError(error: MediaError | null | undefined): string {
  // Numeric codes match MediaError.MEDIA_ERR_* without requiring the global.
  switch (error?.code) {
    case 1: // MEDIA_ERR_ABORTED
      return t('media.error_aborted');
    case 2: // MEDIA_ERR_NETWORK
      return t('media.error_network');
    case 3: // MEDIA_ERR_DECODE
      return t('media.error_decode');
    case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED
      return t('media.error_unsupported');
    default:
      return t('media.error_unknown');
  }
}

/**
 * User-facing reason for a rejected `play()`. Returns '' when the rejection is
 * benign (an AbortError from a pause/seek race) and should stay silent.
 */
export function describePlayRejection(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'AbortError') return '';
    if (error.name === 'NotAllowedError') return t('media.error_not_allowed');
    if (error.name === 'NotSupportedError') return t('media.error_unsupported');
  }
  return t('media.error_unknown');
}
