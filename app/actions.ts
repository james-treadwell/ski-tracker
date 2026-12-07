'use server';

import { cookies } from 'next/headers';
import { type Units, UNITS, UNITS_COOKIE } from '@/lib/units';

const ONE_YEAR_S = 60 * 60 * 24 * 365;

/** Save the reader's units. As a Server Action, the response carries the page re-rendered in them. */
export async function setUnits(units: Units): Promise<void> {
  if (!UNITS.includes(units)) return;
  (await cookies()).set(UNITS_COOKIE, units, {
    path: '/',
    maxAge: ONE_YEAR_S,
    sameSite: 'lax',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
  });
}
