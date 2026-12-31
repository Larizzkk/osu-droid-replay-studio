/**
 * Shared fetch helpers. On the static GitHub Pages build every /api/* path
 * answers with an HTML 404 page, so JSON bodies must be read defensively.
 */

/**
 * Base URL of the Express API, taken from VITE_API_BASE at build time.
 * The GitHub Pages workflow points it at the deployed server; builds
 * without it (local dev, the server's own copy) keep relative paths and
 * talk to whatever host serves the page.
 */
const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '');

/** Prefixes an /api/* path with the configured API base URL. */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/** True when an external API base URL is configured. */
export function hasApiBase(): boolean {
  return API_BASE !== '';
}

/** Public origin for API links: the configured base, else the page origin. */
export function apiOrigin(): string {
  if (API_BASE) return API_BASE;
  return typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
}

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
