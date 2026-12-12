/**
 * App-side boundary for the privacy-first ads SDK (`@flaxia/ads-sdk`).
 *
 * The implementation is a vendored copy of
 * `flaxia-ads/packages/client-sdk/src`, kept under `packages/ads-sdk/src` so it
 * can be reviewed, tested and re-synced independently of the app. Flaxia
 * imports through this file to keep the dependency boundary explicit.
 *
 * When the package is published (or installed from a separate repository),
 * replace the re-export below with:
 *
 *   export * from '@flaxia/ads-sdk';
 */
export * from '../../../packages/ads-sdk/src/index.ts';
