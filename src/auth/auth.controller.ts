import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { Public } from './public.decorator';
import { Roles } from '../common/roles.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService, private readonly mfaService: MfaService) {}

  // Admin-only. This used to be public and let the caller choose their own role.
  @Post('register')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  register(@Body() registerDto: RegisterDto, @Req() req: any) {
    return this.authService.register(registerDto, req.user);
  }

  @Public()
  @Post('login')
  login(@Body() loginDto: LoginDto, @Req() req: any) {
    return this.authService.login(loginDto, req.ip);
  }

  @Post('change-password')
  changePassword(@Body() body: { currentPassword: string; newPassword: string }, @Req() req: any) {
    return this.authService.changePassword(req.user.userId, body?.currentPassword, body?.newPassword);
  }

  @Get('me')
  me(@Req() req: any) {
    return this.authService.me(req.user.userId);
  }

  // ── MFA ──────────────────────────────────────────────────────────────────
  @Post('mfa/setup')
  mfaSetup(@Req() req: any) {
    return this.mfaService.startSetup(req.user.userId, req.user.email);
  }

  @Post('mfa/confirm-setup')
  mfaConfirmSetup(@Body() body: { code: string }, @Req() req: any) {
    return this.mfaService.confirmSetup(req.user.userId, body?.code);
  }

  @Post('mfa/disable')
  mfaDisable(@Body() body: { password: string; code: string }, @Req() req: any) {
    return this.mfaService.disable(req.user.userId, body?.password, body?.code);
  }

  @Public()
  @Post('mfa/verify-login')
  mfaVerifyLogin(@Body() body: { mfaToken: string; code: string }, @Req() req: any) {
    return this.mfaService.verifyLogin(body?.mfaToken, body?.code, req.ip);
  }
}
