/**
 * Basic auth in front of /admin. The admin page and its Server Actions check again on their own
 * (lib/admin/auth.ts), since this matcher doesn't see Server Action POSTs sent to other routes.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { BASIC_CHALLENGE, isAdmin } from '@/lib/admin/auth';

export function proxy(request: NextRequest) {
  if (isAdmin(request.headers.get('authorization'))) return NextResponse.next();
  return new NextResponse('Authentication required.', {
    status: 401,
    headers: { 'WWW-Authenticate': BASIC_CHALLENGE, 'Cache-Control': 'no-store' },
  });
}

export const config = {
  matcher: ['/admin', '/admin/:path*'],
};
