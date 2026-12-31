import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsMongoId, IsOptional, IsString, Length, MaxLength } from 'class-validator';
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

  /** Champs gardés tels que l'IA les a proposés ; par défaut, ceux envoyés ci-dessus. */
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsIn(['title', 'description', 'type', 'severity', 'place', 'site'], { each: true })
  fields?: string[];
}

/** Réponse du déclarant quand l'analyse veut faire évacuer le site. */
export class EvacuationDto {
  /** cancel : pas de danger immédiat ; now : sans attendre ; site : dire quel site, puis compter. */
  @IsIn(['cancel', 'now', 'site'])
  action: 'cancel' | 'now' | 'site';

  @IsOptional() @IsMongoId()
  siteId?: string;
}
