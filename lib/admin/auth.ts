/**
 * HTTP Basic auth for /admin against the ADMIN_PASSWORD env var (any username). Checked in three
 * places: proxy.ts for every /admin request, the admin page itself, and each admin Server Action.
 * Server Actions are POSTs that can be sent to any route, so a proxy matcher alone doesn't cover them.
 *
 * Fails closed: with ADMIN_PASSWORD unset, nobody gets in.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export const ADMIN_REALM = 'Snowcast admin';
/** The 401 challenge that makes browsers show their sign-in prompt. */
export const BASIC_CHALLENGE = `Basic realm="${ADMIN_REALM}", charset="UTF-8"`;

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** The password from an `Authorization: Basic …` header, or null if the header isn't one. */
export function basicPassword(header: string | null | undefined): string | null {
  const match = header?.match(/^Basic\s+([A-Za-z0-9+/=]+)\s*$/i);
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon === -1 ? null : decoded.slice(colon + 1); // passwords may contain ':'
}

/**
 * True when the header carries the expected password. Compares SHA-256 digests in constant time,
 * so neither the content nor the length of the password leaks through timing.
 */
export function checkBasicAuth(header: string | null | undefined, expected: string | undefined): boolean {
  if (!expected) return false;
  const given = basicPassword(header);
  if (given === null) return false;
  return timingSafeEqual(sha256(given), sha256(expected));
}

/** checkBasicAuth against the ADMIN_PASSWORD env var. */
export const isAdmin = (authorization: string | null | undefined) => checkBasicAuth(authorization, process.env.ADMIN_PASSWORD);
