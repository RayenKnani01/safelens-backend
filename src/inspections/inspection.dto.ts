import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsBoolean, IsDateString, IsIn, IsInt, IsMongoId, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

export class ChecklistItemDto {
  @IsOptional() @IsString() @MaxLength(40)
  key?: string;

  @ApiProperty() @IsString() @MinLength(3) @MaxLength(200)
  text: string;

  @ApiPropertyOptional({ enum: ['low', 'medium', 'high', 'critical'] })
  @IsOptional() @IsIn(['low', 'medium', 'high', 'critical'])
  severity?: string;
}

export class ChecklistDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(120)
  name: string;

  @IsOptional() @IsString() @MaxLength(500)
  description?: string;

  @ApiProperty({ type: [ChecklistItemDto] })
  @ValidateNested({ each: true }) @Type(() => ChecklistItemDto) @ArrayMinSize(1) @ArrayMaxSize(60)
  items: ChecklistItemDto[];

  @IsOptional() @IsBoolean()
  active?: boolean;
}

export class PlanInspectionDto {
  @ApiProperty() @IsMongoId() templateId: string;
  @ApiProperty() @IsMongoId() assigneeId: string;
  @IsOptional() @IsMongoId() siteId?: string;
  @ApiProperty({ example: '2027-01-15' }) @IsDateString() dueDate: string;
}

export class AnswerDto {
  @ApiProperty() @IsString() key: string;
  @ApiProperty({ enum: ['ok', 'nok', 'na'] }) @IsIn(['ok', 'nok', 'na']) value: string;
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class CompleteInspectionDto {
  @ApiProperty({ type: [AnswerDto] })
  @ValidateNested({ each: true }) @Type(() => AnswerDto) @ArrayMaxSize(60)
  answers: AnswerDto[];

  @IsOptional() @IsString() @MaxLength(1000)
  note?: string;
}

export class ListInspectionsQuery {
  @IsOptional() @IsIn(['mine', 'all']) scope?: 'mine' | 'all';
  @IsOptional() @IsIn(['planned', 'done', 'overdue']) status?: 'planned' | 'done' | 'overdue';
}

export class StartInspectionDto {
  @ApiProperty() @IsMongoId() templateId: string;
  @IsOptional() @IsMongoId() siteId?: string;
}

export class ScheduleDto {
  @ApiProperty() @IsMongoId() templateId: string;
  @ApiProperty() @IsMongoId() assigneeId: string;
  @IsOptional() @IsMongoId() siteId?: string;
  @ApiProperty({ enum: ['weekly', 'monthly'] }) @IsIn(['weekly', 'monthly']) frequency: 'weekly' | 'monthly';
  @ApiPropertyOptional({ description: '1 = lundi … 7 = dimanche' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(7)
  weekday?: number;
  @ApiPropertyOptional({ description: '1 à 28' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(28)
  dayOfMonth?: number;
  @ApiPropertyOptional({ example: '2027-01-04' }) @IsOptional() @IsDateString() startDate?: string;
}

export class UpdateScheduleDto {
  @ApiProperty() @IsBoolean() active: boolean;
}

export class PhotoDto {
  @ApiProperty() @IsString() @MaxLength(40) itemKey: string;
}
