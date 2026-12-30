import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsMongoId, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { MarkerKind, SiteKind, ZoneKind } from './site.schema';

const clean = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value);
/** Zone de travail : la Tunisie et ses champs en mer. Repère aussi une latitude et une longitude inversées. */
const outside = { message: 'Cette position n’est pas en Tunisie. Vérifiez la latitude et la longitude.' };

export class CreateSiteDto {
  @ApiProperty({ example: 'Champ de Laarich' }) @Transform(clean) @IsString() @MinLength(3) @MaxLength(80) name: string;
  @ApiPropertyOptional({ example: 'LAR' }) @IsOptional() @Transform(clean) @Matches(/^$|^[A-Za-z0-9]{2,6}$/, { message: 'Le code a 2 à 6 lettres ou chiffres' }) code?: string;
  @ApiProperty({ enum: SiteKind }) @IsEnum(SiteKind) kind: SiteKind;
  @ApiPropertyOptional() @IsOptional() @Transform(clean) @IsString() @MaxLength(80) location?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(clean) @IsString() @MaxLength(80) operator?: string;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(29.5, outside) @Max(38.5, outside) lat: number;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(7, outside) @Max(13.5, outside) lng: number;
  @ApiPropertyOptional({ description: 'Position à préciser plus tard' }) @IsOptional() @IsBoolean() approximate?: boolean;
}

export class UpdateSiteDto {
  @ApiPropertyOptional() @ValidateIf((o) => o.name !== undefined) @Transform(clean) @IsString() @MinLength(3) @MaxLength(80) name?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(clean) @Matches(/^$|^[A-Za-z0-9]{2,6}$/, { message: 'Le code a 2 à 6 lettres ou chiffres' }) code?: string;
  @ApiPropertyOptional({ enum: SiteKind }) @ValidateIf((o) => o.kind !== undefined) @IsEnum(SiteKind) kind?: SiteKind;
  @ApiPropertyOptional() @IsOptional() @Transform(clean) @IsString() @MaxLength(80) location?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(clean) @IsString() @MaxLength(80) operator?: string;
  /** Les deux ensemble, ou aucune. */
  @ApiPropertyOptional() @ValidateIf((o) => o.lat !== undefined || o.lng !== undefined) @Type(() => Number) @IsNumber() @Min(29.5, outside) @Max(38.5, outside) lat?: number;
  @ApiPropertyOptional() @ValidateIf((o) => o.lat !== undefined || o.lng !== undefined) @Type(() => Number) @IsNumber() @Min(7, outside) @Max(13.5, outside) lng?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() approximate?: boolean;
}

export class CloseSiteDto {
  @ApiProperty({ example: 'Champ abandonné en novembre' }) @Transform(clean) @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

export class ZoneDto {
  @ApiProperty({ example: 'Puits EB-12' }) @Transform(clean) @IsString() @MinLength(2) @MaxLength(60) name: string;
  @ApiProperty({ enum: ZoneKind }) @IsEnum(ZoneKind) kind: ZoneKind;
}

const onPlan = { message: 'Position hors du plan' };
class SpotDto {
  @ApiProperty() @IsNumber() @Min(0, onPlan) @Max(1, onPlan) x: number;
  @ApiProperty() @IsNumber() @Min(0, onPlan) @Max(1, onPlan) y: number;
}
class ZoneSpotDto extends SpotDto {
  @ApiProperty() @IsMongoId() id: string;
}
class MarkerDto extends SpotDto {
  @ApiProperty({ enum: MarkerKind }) @IsEnum(MarkerKind) kind: MarkerKind;
  @ApiPropertyOptional() @IsOptional() @Transform(clean) @IsString() @MaxLength(60) label?: string;
}

/** Tout ce qui est posé sur le plan, en une fois. Une zone absente n'y est plus. */
export class LayoutDto {
  @ApiProperty({ type: [ZoneSpotDto] }) @IsArray() @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => ZoneSpotDto) zones: ZoneSpotDto[];
  @ApiProperty({ type: [MarkerDto] }) @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => MarkerDto) markers: MarkerDto[];
}
