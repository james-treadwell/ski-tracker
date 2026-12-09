import { describe, expect, it } from 'vitest';
import { basicPassword, checkBasicAuth } from './auth';

const basic = (userPass: string) => `Basic ${Buffer.from(userPass, 'utf8').toString('base64')}`;

describe('basicPassword', () => {
  it('reads the password after the first colon, ignoring the username', () => {
    expect(basicPassword(basic('admin:s3cret'))).toBe('s3cret');
    expect(basicPassword(basic(':s3cret'))).toBe('s3cret');
    expect(basicPassword(basic('admin:pa:ss'))).toBe('pa:ss');
  });

  it('rejects anything that isn’t a Basic header', () => {
    expect(basicPassword(null)).toBeNull();
    expect(basicPassword('Bearer abc')).toBeNull();
    expect(basicPassword(basic('no-colon'))).toBeNull();
    expect(basicPassword('Basic !!!')).toBeNull();
  });
});

describe('checkBasicAuth', () => {
  it('accepts the right password with any username', () => {
    expect(checkBasicAuth(basic('anyone:s3cret'), 's3cret')).toBe(true);
    expect(checkBasicAuth(basic('admin:pässwörd'), 'pässwörd')).toBe(true);
  });

  it('rejects wrong, missing or prefix passwords', () => {
    expect(checkBasicAuth(basic('admin:wrong'), 's3cret')).toBe(false);
    expect(checkBasicAuth(basic('admin:s3cre'), 's3cret')).toBe(false);
    expect(checkBasicAuth(basic('admin:'), 's3cret')).toBe(false);
    expect(checkBasicAuth(null, 's3cret')).toBe(false);
  });

  it('fails closed when no password is configured', () => {
    expect(checkBasicAuth(basic('admin:'), undefined)).toBe(false);
    expect(checkBasicAuth(basic('admin:'), '')).toBe(false);
  });
});
