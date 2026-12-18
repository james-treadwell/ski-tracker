/** Sign-in settings shared by lib/auth.ts and the sign-in UI, without loading Better Auth. */

export const SIGN_IN_PATH = '/sign-in';

export const MAGIC_LINK_MINUTES = 15;

/** Google sign-in is offered only when both credentials are set. Server only: these env vars never reach the browser. */
export const googleEnabled = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

/**
 * Where to go after signing in: a same-site path from ?callbackURL=, or the home page. Anything else
 * (another origin, a protocol-relative URL, the sign-in page itself) falls back to '/'.
 */
export function safeCallbackURL(raw: string | string[] | undefined): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
  const path = raw.split(/[?#]/, 1)[0];
  return path === SIGN_IN_PATH ? '/' : raw;
}
