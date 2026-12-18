/**
 * The magic-link email, sent with Resend like the failure alerts (lib/alerts.ts). Without
 * RESEND_API_KEY the link goes to the server console outside production, so local sign-in works;
 * in production it throws, so the sign-in form shows an error instead of claiming it sent.
 */
import { Resend } from 'resend';
import { MAGIC_LINK_MINUTES } from './auth-config';

const DEFAULT_FROM = 'Snowcast <onboarding@resend.dev>';

export async function sendMagicLink({ email, url }: { email: string; url: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === 'production') throw new Error('RESEND_API_KEY is not set, so sign-in emails cannot be sent');
    console.log(`[auth] RESEND_API_KEY is not set. Sign-in link for ${email}: ${url}`);
    return;
  }
  const { error } = await new Resend(apiKey).emails.send({
    from: process.env.AUTH_EMAIL_FROM || process.env.ALERT_EMAIL_FROM || DEFAULT_FROM,
    to: email,
    subject: 'Sign in to Snowcast',
    text: [
      'Sign in to Snowcast with this link:',
      url,
      `It works once and expires in ${MAGIC_LINK_MINUTES} minutes. If you didn't ask to sign in, you can ignore this email.`,
    ].join('\n\n'),
  });
  if (error) throw new Error(`Resend failed: ${error.name}: ${error.message}`);
}
