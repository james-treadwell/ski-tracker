import { beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({ headers: new Headers() }));
const auth = vi.hoisted(() => ({ loaded: false, getSession: vi.fn() }));

vi.mock('next/headers', () => ({ headers: async () => request.headers }));
vi.mock('./auth', () => {
  auth.loaded = true;
  return { auth: { api: { getSession: auth.getSession } } };
});

const { getSignedInUser } = await import('./session');

beforeEach(() => {
  auth.getSession.mockReset();
});

describe('getSignedInUser', () => {
  it('is null for a visitor without a session cookie, without loading Better Auth or reading the database', async () => {
    request.headers = new Headers({ cookie: 'units=metric' });

    expect(await getSignedInUser()).toBeNull();
    expect(auth.loaded).toBe(false);
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it('looks up the session when the cookie is present and returns only the email', async () => {
    request.headers = new Headers({ cookie: 'better-auth.session_token=abc.def' });
    auth.getSession.mockResolvedValue({ user: { id: 'u1', email: 'skier@example.com', name: '' }, session: { id: 's1' } });

    expect(await getSignedInUser()).toEqual({ email: 'skier@example.com' });
    expect(auth.getSession).toHaveBeenCalledWith({ headers: request.headers });
  });

  it('is null when the cookie no longer matches a session', async () => {
    request.headers = new Headers({ cookie: '__Secure-better-auth.session_token=stale' });
    auth.getSession.mockResolvedValue(null);

    expect(await getSignedInUser()).toBeNull();
  });
});
