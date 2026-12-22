import { NextRequest, NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import {
  executeStatement,
  queryOne,
  queryRows,
  withTransaction,
} from '@/lib/db';
import {
  ensureUsernameLoginsMigrated,
  requireAuth,
} from '@/lib/security/auth';
import { hashPassword } from '@/lib/security/encryption';
import {
  ApiError,
  handleApiError,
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
 * GET /api/users
 * Lists all Super Admin and Dealership user logins with their assigned dealerships.
 */
export async function GET() {
  try {
    await requireAuth({ roles: ['super_admin'] });
    await ensureUsernameLoginsMigrated();

    const userRows = await queryRows<RowDataPacket>(
      `SELECT id, email, full_name, role, is_active, last_login_at, created_at
       FROM users
       ORDER BY (role = 'super_admin') DESC, full_name ASC`
    );

    const accessRows = await queryRows<RowDataPacket>(
      `SELECT uda.user_id, d.id AS dealer_id, d.dealer_name, d.dealer_code
       FROM user_dealer_access uda
       INNER JOIN dealers d ON d.id = uda.dealer_id
       WHERE d.is_active = 1
       ORDER BY d.dealer_name ASC`
    );

    const accessMap = new Map<
      number,
      Array<{ id: number; dealerName: string; dealerCode: string }>
    >();
    for (const r of accessRows) {
      const uid = Number(r.user_id);
      if (!accessMap.has(uid)) {
        accessMap.set(uid, []);
      }
      accessMap.get(uid)!.push({
        id: Number(r.dealer_id),
        dealerName: String(r.dealer_name),
        dealerCode: String(r.dealer_code),
      });
    }

    const users = userRows.map((u) => {
      const id = Number(u.id);
      const assigned = accessMap.get(id) || [];
      return {
        id,
        email: String(u.email),
        fullName: String(u.full_name),
        role: u.role as UserRole,
        isActive: Boolean(u.is_active),
        lastLoginAt: u.last_login_at ? String(u.last_login_at) : null,
        createdAt: String(u.created_at),
        dealerIds: assigned.map((d) => d.id),
        dealers: assigned,
      };
    });

    return NextResponse.json({ success: true, users });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/users
 * Creates a new Dealership User (or Admin) login scoped to specific dealerships.
 */
export async function POST(request: NextRequest) {
  try {
    await requireAuth({ roles: ['super_admin'] });
    await ensureUsernameLoginsMigrated();
    const body = (await request.json()) as {
      username?: string;
      email?: string;
      fullName?: string;
      password?: string;
      role?: UserRole;
      dealerIds?: number[];
    };

    const rawUsername = (body.username ?? body.email ?? '').trim();
    const cleanInput = rawUsername.includes('@')
      ? rawUsername.split('@')[0]
      : rawUsername;
    const username = validateUsername(cleanInput || null);
    const fullName = sanitizeText(body.fullName, 191);
    const password = typeof body.password === 'string' ? body.password : '';
    const role: UserRole =
      body.role && ALLOWED_ROLES.includes(body.role)
        ? body.role
        : 'dealer_admin';

    if (!username || !fullName) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Username and display name are required.'
      );
    }

    if (password.length < 6) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Password must be at least 6 characters long.'
      );
    }

    const dealerIds = Array.isArray(body.dealerIds)
      ? Array.from(
          new Set(
            body.dealerIds
              .map((id) => Number(id))
              .filter((id) => Number.isInteger(id) && id > 0)
          )
        )
      : [];

    if (role !== 'super_admin' && dealerIds.length === 0) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        'Assign at least one Dealership/Account for non-Super Admin users.'
      );
    }

    const existing = await queryOne<RowDataPacket>(
      `SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1`,
      [username]
    );
    if (existing) {
      throw new ApiError(
        409,
        'USERNAME_EXISTS',
        `A user with username "${username}" already exists.`
      );
    }

    const passwordHash = await hashPassword(password);

    const newUserId = await withTransaction(async (conn) => {
      const ins = await executeStatement(
        `INSERT INTO users (email, full_name, password_hash, role, is_active)
         VALUES (?, ?, ?, ?, 1)`,
        [username, fullName, passwordHash, role],
        conn
      );
      const uid = Number(ins.insertId);

      if (role !== 'super_admin') {
        for (const dId of dealerIds) {
          await executeStatement(
            `INSERT INTO user_dealer_access (user_id, dealer_id) VALUES (?, ?)`,
            [uid, dId],
            conn
          );
        }
      }

      return uid;
    });

    return NextResponse.json(
      {
        success: true,
        userId: newUserId,
        message: `Created username "${username}" successfully.`,
      },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
