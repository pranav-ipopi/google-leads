import { NextResponse } from 'next/server';
import {
  revokeCurrentSession,
  SESSION_COOKIE_NAME,
} from '@/lib/security/auth';
import { handleApiError } from '@/lib/security/validation';

export async function POST() {
  try {
    await revokeCurrentSession();
    const response = NextResponse.json({ success: true });
    response.cookies.delete(SESSION_COOKIE_NAME);
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
