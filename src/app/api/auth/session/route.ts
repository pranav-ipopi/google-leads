import { NextResponse } from 'next/server';
import {
  getCurrentUser,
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

export async function GET() {
  try {
    const user = await getCurrentUser();
    return NextResponse.json({
      success: true,
      authenticated: Boolean(user),
      user,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
