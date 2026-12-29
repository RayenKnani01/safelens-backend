import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsMongoId, IsOptional, Matches, Max, Min } from 'class-validator';
import { PermitType } from '../permits/permit.catalog';

export class CheckWeatherQuery {
  @ApiProperty() @IsMongoId() siteId: string;
  @ApiProperty({ enum: PermitType }) @IsEnum(PermitType) type: PermitType;
  @ApiProperty() @IsDateString() from: string;
  @ApiProperty() @IsDateString() to: string;
}

export class HeatChartQuery {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24) months?: number;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() siteId?: string;
}

export class ReplayDto {
  @ApiProperty({ example: '2026-07-26' }) @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date attendue : AAAA-MM-JJ' }) day: string;
}
