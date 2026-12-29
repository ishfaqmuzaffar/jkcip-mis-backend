import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma.service';
import { RequestUser } from '../common/access-scope';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(configService: ConfigService, private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_SECRET'),
      passReqToCallback: true,
    });
  }

  // The user is re-read on every request, so deactivating an account or
  // changing its role / access level takes effect immediately rather than
  // when the token expires.
  async validate(req: any, payload: any): Promise<RequestUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true, email: true, role: true, fullName: true, status: true,
        accessLevel: true, district: true, piu: true, passwordChangedAt: true, mustChangePassword: true,
      },
    });
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Account is inactive');
    // Tokens issued before the last password change are no longer valid.
    if (user.passwordChangedAt && payload.iat && payload.iat * 1000 < user.passwordChangedAt.getTime() - 1000) {
      throw new UnauthorizedException('Session expired, please sign in again');
    }
    // With a temporary password, only the profile and the password change itself are allowed.
    const path: string = (req.originalUrl || req.url || '').split('?')[0];
    if (user.mustChangePassword && !/\/auth\/(me|change-password)$/.test(path)) {
      throw new ForbiddenException('Change your temporary password before continuing');
    }
    return {
      userId: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      accessLevel: user.accessLevel,
      district: user.district,
      piu: user.piu,
    };
  }
}
