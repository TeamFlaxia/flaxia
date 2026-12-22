/**
 * Public URL for an R2 media key used in og:image / twitter:image.
 *
 * The key is appended verbatim. `/api/images/*` reads the key from the request
 * path, so percent-encoding the whole key turns `gif/x.png` into `gif%2Fx.png`,
 * which no longer matches the stored object: the crawler gets a 404 and the
 * share card loses its image. Upload keys are restricted to `[A-Za-z0-9_./-]`,
 * so they are already URL-safe.
 */
export function ogImageUrl(origin: string, key: string): string {
  return `${origin}/api/images/${key}`;
}
