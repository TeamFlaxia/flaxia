/**
 * Error detail for failed API responses.
 *
 * The body is read once as text and only then parsed as JSON: calling
 * json() first and text() after a parse failure loses the detail because the
 * body is already consumed.
 */
export async function responseErrorMessage(response: Response, fallback: string): Promise<string> {
  let detail = '';
  try {
    const text = await response.text();
    if (text) {
      try {
        const body = JSON.parse(text) as { error?: string };
        detail = body?.error ?? text;
      } catch {
        detail = text;
      }
    }
  } catch {
    // Body unreadable: keep the fallback.
  }
  detail = detail.trim().slice(0, 200);
  return detail ? `${fallback}: ${detail}` : fallback;
}
