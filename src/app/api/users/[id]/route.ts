import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import {
  executeStatement,
  queryOne,
  withTransaction,
} from '@/lib/db';
import { requireAuth } from '@/lib/security/auth';
import { hashPassword } from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
  parsePositiveInt,
  sanitizeText,
  validateUsername,
} from '@/lib/security/validation';
import type { UserRole } from '@/types/ads';

const ALLOWED_ROLES: UserRole[] = [
  'super_admin',
  'dealer_admin',
  'analyst',
  'viewer',
];

/**
 * PATCH /api/users/[id]
 * Updates assigned dealerships, role, password, fullName, or active status.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const currentAdmin = await requireAuth({ roles: ['super_admin'] });
    const { id } = await context.params;
    const targetUserId = parsePositiveInt(id, 'userId');

    const existing = await queryOne<RowDataPacket>(
      `SELECT id, role FROM users WHERE id = ? LIMIT 1`,
      [targetUserId]
    );
    if (!existing) {
      throw new ApiError(404, 'USER_NOT_FOUND', 'User was not found.');
    }

    const body = (await request.json()) as {
      username?: string;
      email?: string;
      fullName?: string;
      password?: string;
      role?: UserRole;
      isActive?: boolean;
      dealerIds?: number[];
    };

    if (targetUserId === currentAdmin.id && body.isActive === false) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'You cannot deactivate your own currently signed-in Super Admin account.'
      );
    }

    if (
      targetUserId === currentAdmin.id &&
      body.role &&
      body.role !== 'super_admin'
    ) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'You cannot remove Super Admin privileges from your own account.'
      );
    }

    const nextRole: UserRole =
      body.role && ALLOWED_ROLES.includes(body.role)
        ? body.role
        : (existing.role as UserRole);

    const updates: string[] = [];
    const params: unknown[] = [];

    const incomingUsername = body.username ?? body.email;
    if (incomingUsername !== undefined) {
      const cleaned = incomingUsername.trim().includes('@')
        ? incomingUsername.trim().split('@')[0]
        : incomingUsername.trim();
      const nextUsername = validateUsername(cleaned || null);
      if (!nextUsername) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Username cannot be empty.'
        );
      }
      const dup = await queryOne<RowDataPacket>(
        `SELECT id FROM users WHERE LOWER(email) = ? AND id <> ? LIMIT 1`,
        [nextUsername, targetUserId]
      );
      if (dup) {
        throw new ApiError(
          409,
          'USERNAME_EXISTS',
          `Username "${nextUsername}" is already taken.`
        );
      }
      updates.push('email = ?');
      params.push(nextUsername);
    }

    if (body.fullName !== undefined) {
      const cleanName = sanitizeText(body.fullName, 191);
      if (!cleanName) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Full name cannot be empty.');
      }
      updates.push('full_name = ?');
      params.push(cleanName);
    }

    if (body.role !== undefined) {
      if (!ALLOWED_ROLES.includes(body.role)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid role specified.');
      }
      updates.push('role = ?');
      params.push(body.role);
    }

    if (body.isActive !== undefined) {
      updates.push('is_active = ?');
      params.push(body.isActive ? 1 : 0);
    }

    let shouldRevokeSessions = body.isActive === false;
    if (body.password && body.password.trim().length > 0) {
      if (body.password.length < 6) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'New password must be at least 6 characters.'
        );
      }
      const pwHash = await hashPassword(body.password);
      updates.push('password_hash = ?');
      params.push(pwHash);
      shouldRevokeSessions = true;
    }

    const dealerIds =
      body.dealerIds !== undefined
        ? Array.from(
            new Set(
              body.dealerIds
                .map((d) => Number(d))
                .filter((d) => Number.isInteger(d) && d > 0)
            )
          )
        : undefined;

    if (
      nextRole !== 'super_admin' &&
      dealerIds !== undefined &&
      dealerIds.length === 0
    ) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Select at least one Dealership/Account for non-Super Admin logins.'
      );
    }

    await withTransaction(async (conn) => {
      if (updates.length > 0) {
        await executeStatement(
          `UPDATE users SET ${updates.join(', ')} WHERE id = ?`,
          [...params, targetUserId],
          conn
        );
      }

      if (dealerIds !== undefined || nextRole === 'super_admin') {
        await executeStatement(
          `DELETE FROM user_dealer_access WHERE user_id = ?`,
          [targetUserId],
          conn
        );
        if (nextRole !== 'super_admin' && dealerIds) {
          for (const dId of dealerIds) {
            await executeStatement(
              `INSERT INTO user_dealer_access (user_id, dealer_id) VALUES (?, ?)`,
              [targetUserId, dId],
              conn
            );
          }
        }
      }

      if (shouldRevokeSessions && targetUserId !== currentAdmin.id) {
        await executeStatement(
          `UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP()
           WHERE user_id = ? AND revoked_at IS NULL`,
          [targetUserId],
          conn
        );
      }
    });

    return NextResponse.json({
      success: true,
      message: 'User access updated successfully.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * DELETE /api/users/[id]
 * Permanently removes a user login and revokes all active sessions.
 */
export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const currentAdmin = await requireAuth({ roles: ['super_admin'] });
    const { id } = await context.params;
    const targetUserId = parsePositiveInt(id, 'userId');

    if (targetUserId === currentAdmin.id) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'You cannot delete your own active Super Admin account.'
      );
    }

    await executeStatement(`DELETE FROM users WHERE id = ?`, [targetUserId]);

    return NextResponse.json({
      success: true,
      message: 'User login deleted.',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
