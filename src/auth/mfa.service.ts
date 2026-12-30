import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { authenticator } from 'otplib';
import * as QRCode from 'qrcode';
import * as bcrypt from 'bcryptjs';
import { randomInt } from 'crypto';
import { PrismaService } from '../prisma.service';
import { AuditService } from '../audit/audit.service';
import { encryptMfaSecret, decryptMfaSecret } from '../common/mfa-crypto';

const MAX_FAILED_MFA = 5;
const LOCK_MINUTES = 15;
const BACKUP_CODE_COUNT = 8;
// Signed with a different secret than the real session token, so an MFA
// pending-token can never be replayed as a Bearer token against the normal
// JwtStrategy (which only ever verifies with JWT_SECRET).
const MFA_TOKEN_SUFFIX = ':mfa-pending';

@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly audit: AuditService,
  ) {}

  private mfaTokenSecret(): string {
    return (this.configService.get<string>('JWT_SECRET') ?? '') + MFA_TOKEN_SUFFIX;
  }

  /** Issued right after a correct password when the account has MFA enabled. Short-lived. */
  async issuePendingToken(userId: number): Promise<string> {
    return this.jwtService.signAsync({ sub: userId, purpose: 'mfa-pending' }, { secret: this.mfaTokenSecret(), expiresIn: '5m' });
  }

  private async verifyPendingToken(mfaToken: string): Promise<number> {
    try {
      const payload = await this.jwtService.verifyAsync(mfaToken, { secret: this.mfaTokenSecret() });
      if (payload?.purpose !== 'mfa-pending' || !payload?.sub) throw new Error('bad payload');
      return payload.sub as number;
    } catch {
      throw new UnauthorizedException('MFA session expired, please sign in again');
    }
  }

  /** Starts (or restarts) setup: generates a new secret, stores it unconfirmed, returns a QR code. */
  async startSetup(userId: number, email: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    if (user.mfaEnabled) throw new BadRequestException('MFA is already enabled — disable it first to reconfigure');

    const secret = authenticator.generateSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { mfaSecret: encryptMfaSecret(secret) } });

    const otpauth = authenticator.keyuri(email, 'JKCIP MIS', secret);
    const qrDataUrl = await QRCode.toDataURL(otpauth);
    return { secret, qrDataUrl };
  }

  /** Confirms setup with a real code from the authenticator app; turns MFA on and issues backup codes. */
  async confirmSetup(userId: number, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.mfaSecret) throw new BadRequestException('Start MFA setup first');
    const secret = decryptMfaSecret(user.mfaSecret);
    if (!code || !authenticator.check(code, secret)) {
      throw new BadRequestException('Incorrect code — check your authenticator app and try again');
    }

    const backupCodes = Array.from({ length: BACKUP_CODE_COUNT }, () => this.generateBackupCode());
    const hashed = await Promise.all(backupCodes.map((c) => bcrypt.hash(c, 10)));
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaEnabled: true, mfaBackupCodes: hashed },
    });
    await this.audit.log({ userId, userEmail: user.email, action: 'MFA_ENABLED', entity: 'auth', path: '/api/auth/mfa/confirm-setup', method: 'POST', statusCode: 201 });
    return { backupCodes };
  }

  async disable(userId: number, password: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    if (!(await bcrypt.compare(password || '', user.password))) {
      throw new BadRequestException('Incorrect password');
    }
    if (!user.mfaEnabled || !user.mfaSecret) throw new BadRequestException('MFA is not enabled');
    const secret = decryptMfaSecret(user.mfaSecret);
    const validTotp = code && authenticator.check(code, secret);
    const validBackup = !validTotp && code && (await this.matchBackupCode(user.mfaBackupCodes, code)) !== null;
    if (!validTotp && !validBackup) throw new BadRequestException('Incorrect code');

    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaEnabled: false, mfaSecret: null, mfaBackupCodes: [] },
    });
    await this.audit.log({ userId, userEmail: user.email, action: 'MFA_DISABLED', entity: 'auth', path: '/api/auth/mfa/disable', method: 'POST', statusCode: 201 });
    return { message: 'MFA disabled' };
  }

  /** Step 2 of login: exchanges the pending token + a TOTP or backup code for a real access token. */
  async verifyLogin(mfaToken: string, code: string, ip?: string) {
    const userId = await this.verifyPendingToken(mfaToken);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const fail = async (reason: string) => {
      if (user) {
        await this.audit.log({ userId: user.id, userEmail: user.email, action: 'MFA_LOGIN_FAILED', entity: 'auth', path: '/api/auth/mfa/verify-login', method: 'POST', statusCode: 401, ip, details: { reason } });
      }
      throw new UnauthorizedException('Incorrect code');
    };

    if (!user || !user.mfaEnabled || !user.mfaSecret) return fail('mfa not enabled');
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new UnauthorizedException(`Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
    }

    const secret = decryptMfaSecret(user.mfaSecret);
    const validTotp = !!code && authenticator.check(code, secret);
    const matchedBackup = validTotp ? null : code ? await this.matchBackupCode(user.mfaBackupCodes, code) : null;

    if (!validTotp && matchedBackup === null) {
      const failed = user.failedLoginCount + 1;
      const lock = failed >= MAX_FAILED_MFA;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60000) : undefined },
      });
      return fail(lock ? `wrong code; locked for ${LOCK_MINUTES} min` : 'wrong code');
    }

    const data: any = { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() };
    if (matchedBackup !== null) {
      data.mfaBackupCodes = user.mfaBackupCodes.filter((_, i) => i !== matchedBackup);
    }
    await this.prisma.user.update({ where: { id: user.id }, data });
    await this.audit.log({
      userId: user.id, userEmail: user.email,
      action: matchedBackup !== null ? 'MFA_LOGIN_BACKUP_CODE' : 'MFA_LOGIN',
      entity: 'auth', path: '/api/auth/mfa/verify-login', method: 'POST', statusCode: 201, ip,
    });

    const accessToken = await this.jwtService.signAsync({ sub: user.id, email: user.email, role: user.role, fullName: user.fullName });
    return { accessToken };
  }

  private async matchBackupCode(hashes: string[], code: string): Promise<number | null> {
    const normalized = code.trim().toUpperCase();
    for (let i = 0; i < hashes.length; i++) {
      if (await bcrypt.compare(normalized, hashes[i])) return i;
    }
    return null;
  }

  private generateBackupCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
    const part = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
    return `${part()}-${part()}`;
  }
}
