import { getSessionCookie } from 'better-auth/cookies';
import { headers } from 'next/headers';

export interface SignedInUser {
  email: string;
}

/**
 * The signed-in user, or null. headers() is request-time data: call this inside a <Suspense>
 * boundary. Without a session cookie it returns null without loading Better Auth or touching the
 * database, so signed-out page views cost nothing extra.
 */
export async function getSignedInUser(): Promise<SignedInUser | null> {
  const requestHeaders = await headers();
  if (!getSessionCookie(requestHeaders)) return null;
  const { auth } = await import('./auth');
  const current = await auth.api.getSession({ headers: requestHeaders });
  return current && { email: current.user.email };
}
