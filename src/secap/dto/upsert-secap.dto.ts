import { IsBoolean, IsDateString, IsEnum, IsOptional, IsString } from 'class-validator';
import { SecapRiskLevel, SecapStatus } from '@prisma/client';

export class UpsertSecapDto {
  @IsOptional()
  @IsEnum(SecapRiskLevel)
  riskCategory?: SecapRiskLevel;

  @IsOptional()
  @IsEnum(SecapRiskLevel)
  climateRiskCategory?: SecapRiskLevel;

  @IsOptional()
  @IsEnum(SecapStatus)
  status?: SecapStatus;

  @IsOptional()
  @IsString()
  environmentalRisks?: string;

  @IsOptional()
  @IsString()
  socialRisks?: string;

  @IsOptional()
  @IsString()
  mitigationMeasures?: string;

  @IsOptional()
  @IsBoolean()
  esmpRequired?: boolean;

  @IsOptional()
  @IsBoolean()
  fpicRequired?: boolean;

  @IsOptional()
  @IsString()
  monitoringRemarks?: string;

  @IsOptional()
  @IsDateString()
  screeningDate?: string;

  @IsOptional()
  @IsDateString()
  lastMonitoredAt?: string;
}
