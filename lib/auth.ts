/**
 * Sign-in with Google or an emailed magic link (Better Auth), with users and sessions in the app's
 * database (the Accounts tables in lib/db/schema.ts). Server only. Loaded by the auth route and, when
 * a request carries a session cookie, by lib/session.ts; signed-out page views never load it.
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { magicLink } from 'better-auth/plugins/magic-link';
import { MAGIC_LINK_MINUTES, SIGN_IN_PATH, googleEnabled } from './auth-config';
import { sendMagicLink } from './auth-email';
import { db } from './db/client';
import { account, session, user, verification } from './db/schema';

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, { provider: 'pg', schema: { user, session, account, verification } }),
  socialProviders: googleEnabled
    ? { google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! } }
    : undefined,
  account: {
    // No trusted providers: Google joins an existing user only when Google says the email is verified.
    accountLinking: { enabled: true, trustedProviders: [] },
  },
  session: {
    // A signed cookie carries the session for 5 minutes, so most signed-in page views skip the database.
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  onAPIError: { errorURL: SIGN_IN_PATH },
  // Sign-in isn't open yet: these answer 404 until the sign-in page and header control come back.
  disabledPaths: ['/sign-in/social', '/sign-in/magic-link', '/magic-link/verify'],
  plugins: [magicLink({ storeToken: 'hashed', expiresIn: MAGIC_LINK_MINUTES * 60, sendMagicLink }), nextCookies()],
});
