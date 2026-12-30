import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsDateString, IsEnum, IsInt, IsLatitude, IsLongitude, IsMongoId, IsOptional, IsString,
  IsUUID, Length, MaxLength, Max, Min, ValidateNested,
} from 'class-validator';
import { IncidentStatus, IncidentType, Severity } from '../incident.enums';

export class LocationDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;
}

export class CreateIncidentDto {
  /** Facultatif pour un brouillon (l'IA peut le proposer) ; obligatoire à l'envoi. */
  @IsOptional() @IsString() @MaxLength(150)
  title?: string;

  @IsOptional() @IsString() @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ enum: IncidentType }) @IsOptional() @IsEnum(IncidentType)
  type?: IncidentType;

  @ApiPropertyOptional({ enum: Severity }) @IsOptional() @IsEnum(Severity)
  severity?: Severity;

  @IsOptional() @ValidateNested() @Type(() => LocationDto)
  location?: LocationDto;

  @IsOptional() @IsString() @MaxLength(200)
  place?: string;

  @IsOptional() @IsMongoId()
  siteId?: string;

  /** Zone du site ; null pour l'enlever. */
  @IsOptional() @IsMongoId()
  zoneId?: string | null;

  @IsOptional() @IsDateString()
  occurredAt?: string;

  /** UUID généré par le mobile pour la synchronisation hors ligne. */
  @IsOptional() @IsUUID()
  clientUuid?: string;

  /** true = envoyer directement (statut submitted), sinon brouillon. */
  @IsOptional() @IsBoolean()
  submit?: boolean;
}

export class UpdateIncidentDto {
  @IsOptional() @IsString() @Length(3, 150)
  title?: string;

  @IsOptional() @IsString() @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ enum: IncidentType }) @IsOptional() @IsEnum(IncidentType)
  type?: IncidentType;

  @ApiPropertyOptional({ enum: Severity }) @IsOptional() @IsEnum(Severity)
  severity?: Severity;

  @IsOptional() @ValidateNested() @Type(() => LocationDto)
  location?: LocationDto;

  @IsOptional() @IsString() @MaxLength(200)
  place?: string;

  @IsOptional() @IsMongoId()
  siteId?: string;

  /** Zone du site ; null pour l'enlever. */
  @IsOptional() @IsMongoId()
  zoneId?: string | null;

  @IsOptional() @IsDateString()
  occurredAt?: string;
}

export class TransitionDto {
  @ApiPropertyOptional({ enum: IncidentStatus }) @IsEnum(IncidentStatus)
  to: IncidentStatus;

  @IsOptional() @IsString() @MaxLength(1000)
  comment?: string;
}

export class ListIncidentsQuery {
  @ApiPropertyOptional({ enum: IncidentStatus, isArray: true, description: 'Un ou plusieurs, séparés par des virgules' })
  @IsOptional() @IsString()
  status?: string;

  @ApiPropertyOptional({ enum: Severity }) @IsOptional() @IsEnum(Severity)
  severity?: Severity;

  @ApiPropertyOptional({ enum: IncidentType }) @IsOptional() @IsEnum(IncidentType)
  type?: IncidentType;

  @IsOptional() @IsMongoId()
  siteId?: string;

  @IsOptional() @IsMongoId()
  zoneId?: string;

  /** Recherche dans la référence, le titre et la description. */
  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @IsOptional() @IsDateString()
  from?: string;

  @IsOptional() @IsDateString()
  to?: string;

  /** true = seulement mes incidents. */
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  mine?: boolean;

  /** true = seulement les sites où je travaille. */
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  mySites?: boolean;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number = 20;
}

export class IncidentZoneDto {
  /** Zone du site ; null pour l'enlever. */
  @IsOptional() @IsMongoId()
  zoneId?: string | null;
}
