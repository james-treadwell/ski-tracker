import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const resend = vi.hoisted(() => ({
  apiKeys: [] as string[],
  sent: [] as Record<string, unknown>[],
  error: null as { name: string; message: string } | null,
}));

vi.mock('resend', () => ({
  Resend: class {
    constructor(apiKey: string) {
      resend.apiKeys.push(apiKey);
    }
    emails = {
      send: async (payload: Record<string, unknown>) => {
        resend.sent.push(payload);
        return resend.error ? { data: null, error: resend.error } : { data: { id: 'email_1' }, error: null };
      },
    };
  },
}));

const { sendMagicLink } = await import('./auth-email');

const LINK = 'https://ski-tracker-alpha.vercel.app/api/auth/magic-link/verify?token=abc&callbackURL=%2F';

beforeEach(() => {
  resend.apiKeys = [];
  resend.sent = [];
  resend.error = null;
  vi.stubEnv('RESEND_API_KEY', 're_test');
  vi.stubEnv('AUTH_EMAIL_FROM', '');
  vi.stubEnv('ALERT_EMAIL_FROM', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('sendMagicLink', () => {
  it('emails the link and its expiry to the address that asked, from the default sender', async () => {
    await sendMagicLink({ email: 'skier@example.com', url: LINK });

    expect(resend.apiKeys).toEqual(['re_test']);
    expect(resend.sent).toHaveLength(1);
    const [email] = resend.sent;
    expect(email).toMatchObject({ from: 'Snowcast <onboarding@resend.dev>', to: 'skier@example.com', subject: 'Sign in to Snowcast' });
    expect(email.text).toContain(LINK);
    expect(email.text).toContain('expires in 15 minutes');
  });

  it('sends from AUTH_EMAIL_FROM, else ALERT_EMAIL_FROM', async () => {
    vi.stubEnv('ALERT_EMAIL_FROM', 'Alerts <alerts@snowcast.test>');
    await sendMagicLink({ email: 'a@example.com', url: LINK });
    vi.stubEnv('AUTH_EMAIL_FROM', 'Snowcast <hello@snowcast.test>');
    await sendMagicLink({ email: 'b@example.com', url: LINK });

    expect(resend.sent.map((e) => e.from)).toEqual(['Alerts <alerts@snowcast.test>', 'Snowcast <hello@snowcast.test>']);
  });

  it('throws when Resend rejects the email', async () => {
    resend.error = { name: 'validation_error', message: 'Invalid `to` field' };
    await expect(sendMagicLink({ email: 'skier@example.com', url: LINK })).rejects.toThrow(Error);
  });

  it('logs the link instead of sending when RESEND_API_KEY is unset outside production', async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await sendMagicLink({ email: 'skier@example.com', url: LINK });

    expect(resend.sent).toEqual([]);
    expect(log.mock.calls.flat().join(' ')).toContain(LINK);
  });

  it('throws when RESEND_API_KEY is unset in production, and logs nothing', async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('NODE_ENV', 'production');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(sendMagicLink({ email: 'skier@example.com', url: LINK })).rejects.toThrow(Error);
    expect(resend.sent).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });
});
