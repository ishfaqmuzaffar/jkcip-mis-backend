import { IsEmail, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { AccessLevel, UserRole } from '@prisma/client';

export class RegisterDto {
  @IsString()
  fullName: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8)
  password: string;

  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @IsOptional()
  @IsString()
  department?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsEnum(AccessLevel)
  accessLevel?: AccessLevel;

  @IsOptional()
  @IsString()
  district?: string;

  @IsOptional()
  @IsString()
  piu?: string;
}
