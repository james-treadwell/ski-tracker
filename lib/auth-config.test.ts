import { describe, expect, it } from 'vitest';
import { safeCallbackURL } from './auth-config';

describe('safeCallbackURL', () => {
  it('keeps a same-site path with its query and hash', () => {
    expect(safeCallbackURL('/resorts/vail?tab=models#hourly')).toBe('/resorts/vail?tab=models#hourly');
  });

  it.each([
    ['missing', undefined],
    ['repeated', ['/a', '/b']],
    ['absolute URL', 'https://evil.example/'],
    ['protocol-relative', '//evil.example/'],
    ['backslash trick', '/\\evil.example'],
    ['relative path', 'resorts/vail'],
    ['the sign-in page', '/sign-in?error=INVALID_TOKEN'],
  ])('falls back to / for a %s value', (_, raw) => {
    expect(safeCallbackURL(raw)).toBe('/');
  });
});
