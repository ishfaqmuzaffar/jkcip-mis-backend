import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { Public } from './public.decorator';
import { Roles } from '../common/roles.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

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
}
