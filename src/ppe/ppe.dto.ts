import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsMongoId, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PPE_KEYS, PpeKey } from './ppe.catalog';
import { IssueReason, REASONS } from './ppe.schema';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MAX = 10_000;

export class PpeSiteQuery {
  @IsOptional() @IsMongoId() siteId?: string;
}

class PpeRef {
  @ApiProperty() @IsMongoId() siteId: string;
  @ApiProperty({ enum: PPE_KEYS }) @IsIn(PPE_KEYS) item: PpeKey;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(6) size?: string;
}

export class ReceiveDto extends PpeRef {
  @ApiProperty() @IsInt() @Min(1) @Max(MAX) quantity: number;
  /** Bon de livraison, fournisseur… */
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) comment?: string;
}

export class CountDto {
  @ApiProperty({ description: 'Quantité réellement comptée' }) @IsInt() @Min(0) @Max(MAX) quantity: number;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(3) @MaxLength(200) comment: string;
}

export class StockMinDto {
  @ApiProperty() @IsInt() @Min(0) @Max(MAX) min: number;
}

export class RequestDto extends PpeRef {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(50) quantity?: number;
  @ApiProperty({ enum: REASONS }) @IsIn(REASONS) reason: IssueReason;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() replacesId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() clientUuid?: string;
}

export class GiveDto {
  /** Répond à une demande : l'EPI, la personne et la quantité viennent d'elle. */
  @ApiPropertyOptional() @IsOptional() @IsMongoId() requestId?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() siteId?: string;
  @ApiPropertyOptional({ enum: PPE_KEYS }) @IsOptional() @IsIn(PPE_KEYS) item?: PpeKey;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(6) size?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(50) quantity?: number;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() holderId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(80) holderName?: string;
  /** Pièce choisie, pour un équipement suivi. */
  @ApiPropertyOptional() @IsOptional() @IsMongoId() unitId?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() replaceAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() clientUuid?: string;
}

export class RefuseDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

export class ReturnDto {
  /** good : en bon état ; worn : usé ou abîmé ; lost : perdu. */
  @ApiProperty({ enum: ['good', 'worn', 'lost'] }) @IsIn(['good', 'worn', 'lost']) state: 'good' | 'worn' | 'lost';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) comment?: string;
}

export class CreateUnitDto {
  @ApiProperty() @IsMongoId() siteId: string;
  @ApiProperty({ enum: PPE_KEYS }) @IsIn(PPE_KEYS) item: PpeKey;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(2) @MaxLength(60) serial: string;
  /** Dernier contrôle connu. Absent : à contrôler avant la première remise. */
  @ApiPropertyOptional() @IsOptional() @IsDateString() lastCheckAt?: string;
}

export class CheckUnitDto {
  @ApiProperty() @IsBoolean() ok: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) comment?: string;
}
