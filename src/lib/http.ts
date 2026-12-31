/**
 * Shared fetch helpers. On the static GitHub Pages build every /api/* path
 * answers with an HTML 404 page, so JSON bodies must be read defensively.
 */

/** Reads a JSON body, turning HTML error pages into a readable message. */
export async function readJsonResponse<T>(res: Response, what: string): Promise<T> {
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('json')) {
    throw new Error(`${what} is unavailable (HTTP ${res.status}).`);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(`${what} returned an unreadable response.`);
  }
}
