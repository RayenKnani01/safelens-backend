import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { IncidentType, Severity } from '../incident.enums';

/** Ce que l'inspecteur garde (éventuellement corrigé) du brouillon de l'IA. */
export class AcceptAiDraftDto {
  @IsOptional() @IsString() @Length(3, 150)
  title?: string;

  @IsOptional() @IsString() @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ enum: IncidentType }) @IsOptional() @IsEnum(IncidentType)
  type?: IncidentType;

  @ApiPropertyOptional({ enum: Severity }) @IsOptional() @IsEnum(Severity)
  severity?: Severity;
}
