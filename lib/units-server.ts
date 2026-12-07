import { cookies } from 'next/headers';
import { parseUnits, type Units, UNITS_COOKIE } from './units';

/**
 * The reader's units, from their cookie. cookies() is request-time data: call this inside a
 * <Suspense> boundary so the rest of the page can still be prerendered.
 */
export async function getUnits(): Promise<Units> {
  return parseUnits((await cookies()).get(UNITS_COOKIE)?.value);
}
