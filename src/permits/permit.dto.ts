import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsMongoId, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength,
  Min, MinLength, ValidateNested,
} from 'class-validator';
import { PermitType } from './permit.catalog';
import { PermitStatus } from './permit.schema';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreatePermitDto {
  @ApiProperty({ enum: PermitType }) @IsEnum(PermitType) type: PermitType;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(5) @MaxLength(150) title: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) description?: string;
  @ApiProperty() @IsMongoId() siteId: string;
  @ApiProperty({ example: 'Séparateur S-201' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) place: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() zoneId?: string | null;
  @ApiProperty() @IsDateString() startAt: string;
  @ApiProperty() @IsDateString() endAt: string;
  /** Responsable des travaux ; le demandeur par défaut. */
  @ApiPropertyOptional() @IsOptional() @IsMongoId() holderId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) company?: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @IsString({ each: true }) @MaxLength(80, { each: true }) workers: string[];
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) isolations?: string;
  /** Précautions propres à ce chantier, en plus de celles du type. */
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(6) @IsString({ each: true }) @MaxLength(160, { each: true }) extraChecks?: string[];
  @ApiPropertyOptional() @IsOptional() @IsUUID() clientUuid?: string;
}

export class CommentDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) comment?: string;
}

export class RescheduleDto {
  @ApiProperty() @IsDateString() startAt: string;
  @ApiProperty() @IsDateString() endAt: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) comment?: string;
}

export class ReasonDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class GasTestDto {
  @ApiProperty({ description: 'Oxygène, en %' }) @Type(() => Number) @IsNumber() @Min(0) @Max(100) o2: number;
  @ApiProperty({ description: 'Gaz inflammable, en % de la LIE' }) @Type(() => Number) @IsNumber() @Min(0) @Max(100) lel: number;
  @ApiProperty({ description: 'H2S, en ppm' }) @Type(() => Number) @IsNumber() @Min(0) @Max(100000) h2s: number;
  @ApiProperty({ description: 'CO, en ppm' }) @Type(() => Number) @IsNumber() @Min(0) @Max(100000) co: number;
}

export class CheckAnswerDto {
  @ApiProperty() @IsString() @MaxLength(40) key: string;
  @ApiProperty({ enum: ['ok', 'na'] }) @IsIn(['ok', 'na']) value: 'ok' | 'na';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) comment?: string;
}

export class ChecksDto {
  @ApiProperty({ type: [CheckAnswerDto] }) @ValidateNested({ each: true }) @Type(() => CheckAnswerDto) @ArrayMaxSize(40) checks: CheckAnswerDto[];
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) comment?: string;
}

export class CloseDto {
  /** Faux : la zone n'est pas en état, le responsable des travaux doit y retourner. */
  @ApiProperty() @IsBoolean() accepted: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) comment?: string;
}

export class PermitPhotoDto {
  @ApiProperty({ enum: ['before', 'after'] }) @IsIn(['before', 'after']) stage: 'before' | 'after';
}

export class ListPermitsQuery {
  /** open = en cours de vie ; done = terminés. */
  @IsOptional() @IsIn(['open', 'done']) state?: 'open' | 'done';
  @IsOptional() @IsEnum(PermitStatus) status?: PermitStatus;
  @IsOptional() @IsEnum(PermitType) type?: PermitType;
  @IsOptional() @IsMongoId() siteId?: string;
  @IsOptional() @IsIn(['mine']) scope?: 'mine';
}
