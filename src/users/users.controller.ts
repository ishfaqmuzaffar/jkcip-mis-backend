import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Req } from '@nestjs/common';
import { AccessLevel, UserRole, UserStatus } from '@prisma/client';
import { UsersService } from './users.service';
import { Roles } from '../common/roles.decorator';
import { passwordProblem } from '../auth/auth.service';
import * as bcrypt from 'bcryptjs';

type UserBody = {
  fullName?: string;
  role?: UserRole;
  department?: string;
  phone?: string;
  accessLevel?: AccessLevel;
  district?: string | null;
  piu?: string | null;
};

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  findAll() {
    return this.usersService.findAll();
  }

  @Get('summary')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  getSummary() {
    return this.usersService.getSummary();
  }

  @Get('scope-options')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  getScopeOptions() {
    return this.usersService.getScopeOptions();
  }

  @Post()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  async create(@Body() body: UserBody & { fullName: string; email: string; password: string }, @Req() req: any) {
    const problem = passwordProblem(body.password);
    if (problem) throw new BadRequestException(problem);
    if (await this.usersService.findByEmail(body.email)) throw new BadRequestException('Email already exists');
    const hashed = await bcrypt.hash(body.password, 10);
    return this.usersService.create({ ...body, password: hashed, mustChangePassword: true }, req.user);
  }

  @Patch(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  update(@Param('id', ParseIntPipe) id: number, @Body() body: UserBody, @Req() req: any) {
    return this.usersService.update(id, body, req.user);
  }

  @Patch(':id/status')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  updateStatus(@Param('id', ParseIntPipe) id: number, @Body('status') status: UserStatus, @Req() req: any) {
    return this.usersService.updateStatus(id, status, req.user);
  }

  @Post(':id/reset-password')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  resetPassword(@Param('id', ParseIntPipe) id: number, @Body('temporaryPassword') temporaryPassword: string, @Req() req: any) {
    const problem = passwordProblem(temporaryPassword);
    if (problem) throw new BadRequestException(problem);
    return this.usersService.resetPassword(id, temporaryPassword, req.user);
  }
}
