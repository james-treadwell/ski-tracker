import { magicLinkClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

/** Browser side of lib/auth.ts, talking to /api/auth on the current origin. */
export const authClient = createAuthClient({ plugins: [magicLinkClient()] });
