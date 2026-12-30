import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { UserRole } from '@prisma/client';
import { UsersService } from '../users/users.service';
import { PrismaService } from '../prisma.service';
import { AuditService } from '../audit/audit.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RequestUser } from '../common/access-scope';
import { MfaService } from './mfa.service';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

/** At least 8 characters with a letter and a digit. Returns an error message, or null if acceptable. */
export function passwordProblem(password: string): string | null {
  if (!password || password.length < 8) return 'Password must be at least 8 characters';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Password must contain both letters and numbers';
  return null;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
  ) {}

  /** Admin-only account creation (the old public sign-up let anyone pick their own role). */
  async register(registerDto: RegisterDto, actor: RequestUser) {
    if (registerDto.role === UserRole.SUPER_ADMIN && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only a super admin can create another super admin');
    }
    const problem = passwordProblem(registerDto.password);
    if (problem) throw new BadRequestException(problem);
    if (await this.usersService.findByEmail(registerDto.email)) {
      throw new BadRequestException('Email already exists');
    }
    const user = await this.usersService.create({
      ...registerDto,
      password: await bcrypt.hash(registerDto.password, 10),
      mustChangePassword: true,
    });
    return { message: 'User registered successfully', user };
  }

  async login(loginDto: LoginDto, ip?: string) {
    const email = loginDto.email.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    const fail = async (reason: string, userId?: number) => {
      await this.audit.log({ userId: userId ?? null, userEmail: email, action: 'LOGIN_FAILED', entity: 'auth', path: '/api/auth/login', method: 'POST', statusCode: 401, ip, details: { reason } });
      throw new UnauthorizedException('Invalid email or password');
    };

    if (!user) return fail('unknown email');

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await this.audit.log({ userId: user.id, userEmail: email, action: 'LOGIN_FAILED', entity: 'auth', path: '/api/auth/login', method: 'POST', statusCode: 401, ip, details: { reason: 'account locked' } });
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new UnauthorizedException(`Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
    }

    if (!(await bcrypt.compare(loginDto.password, user.password))) {
      const failed = user.failedLoginCount + 1;
      const lock = failed >= MAX_FAILED_LOGINS;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: lock ? 0 : failed,
          lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60000) : undefined,
        },
      });
      return fail(lock ? `wrong password; locked for ${LOCK_MINUTES} min` : 'wrong password', user.id);
    }

    if (user.status !== 'ACTIVE') return fail('inactive account', user.id);

    if (user.mfaEnabled) {
      // Password is correct, but the session isn't granted until the second factor
      // checks out. Don't reset failedLoginCount yet — verifyLogin reuses the same
      // lockout counter for bad MFA codes, and resetting it here would let a MFA
      // brute-force attempt start with a fresh allowance every time.
      await this.audit.log({ userId: user.id, userEmail: user.email, action: 'LOGIN_PASSWORD_OK_MFA_PENDING', entity: 'auth', path: '/api/auth/login', method: 'POST', statusCode: 200, ip });
      const mfaToken = await this.mfa.issuePendingToken(user.id);
      return { mfaRequired: true, mfaToken };
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });
    await this.audit.log({ userId: user.id, userEmail: user.email, action: 'LOGIN', entity: 'auth', path: '/api/auth/login', method: 'POST', statusCode: 201, ip });

    const accessToken = await this.jwtService.signAsync({
      sub: user.id, email: user.email, role: user.role, fullName: user.fullName,
    });
    return {
      message: 'Login successful',
      accessToken,
      user: await this.usersService.findById(user.id),
    };
  }

  async changePassword(userId: number, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    if (!(await bcrypt.compare(currentPassword || '', user.password))) {
      throw new BadRequestException('Current password is incorrect');
    }
    const problem = passwordProblem(newPassword);
    if (problem) throw new BadRequestException(problem);
    if (await bcrypt.compare(newPassword, user.password)) {
      throw new BadRequestException('New password must be different from the current one');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: await bcrypt.hash(newPassword, 10), mustChangePassword: false, passwordChangedAt: new Date() },
    });
    // Return a fresh token: tokens issued before the change are now rejected.
    const accessToken = await this.jwtService.signAsync({
      sub: user.id, email: user.email, role: user.role, fullName: user.fullName,
    });
    return { message: 'Password changed', accessToken };
  }

  async me(userId: number) {
    return this.usersService.findById(userId);
  }
}
