import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsMongoId, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { EmergencyKind } from './emergency.schema';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class PositionDto {
  @ApiPropertyOptional() @ValidateIf((o) => o.lat !== undefined || o.lng !== undefined) @Type(() => Number) @IsNumber() @Min(-90) @Max(90) lat?: number;
  @ApiPropertyOptional() @ValidateIf((o) => o.lat !== undefined || o.lng !== undefined) @Type(() => Number) @IsNumber() @Min(-180) @Max(180) lng?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) accuracy?: number;
}

export class StartDto extends PositionDto {
  /** sos : « j'ai besoin d'aide » ; evacuation : un responsable fait sortir tout le monde. */
  @ApiProperty({ enum: ['sos', 'evacuation'] }) @IsIn(['sos', 'evacuation']) type: 'sos' | 'evacuation';
  @ApiPropertyOptional() @IsOptional() @IsMongoId() siteId?: string;
  @ApiPropertyOptional({ enum: EmergencyKind }) @IsOptional() @IsEnum(EmergencyKind) kind?: EmergencyKind;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) message?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() drill?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsUUID() clientUuid?: string;
}

export class AnswerDto extends PositionDto {
  @ApiProperty({ enum: ['safe', 'help', 'away'] }) @IsIn(['safe', 'help', 'away']) status: 'safe' | 'help' | 'away';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) note?: string;
}

export class DetailsDto {
  @ApiPropertyOptional({ enum: EmergencyKind }) @IsOptional() @IsEnum(EmergencyKind) kind?: EmergencyKind;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) message?: string;
}

export class CloseEmergencyDto {
  @ApiProperty({ enum: ['resolved', 'false_alarm'] }) @IsIn(['resolved', 'false_alarm']) outcome: 'resolved' | 'false_alarm';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) comment?: string;
}

export class SiteEmergencyDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(160) assemblyPoint?: string;
  /** Vide pour l'effacer. */
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @Matches(/^$|^\+?[\d ]{3,18}$/, { message: 'Numéro de téléphone invalide' }) emergencyPhone?: string;
}
