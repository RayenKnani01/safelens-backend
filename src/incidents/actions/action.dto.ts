import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsIn, IsMongoId, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateActionDto {
  @ApiProperty({ example: 'Baliser la zone et poser un bac de rétention' })
  @IsString() @MinLength(3) @MaxLength(200)
  title: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(2000)
  description?: string;

  @ApiProperty() @IsMongoId()
  assigneeId: string;

  @ApiProperty({ example: '2027-01-10' }) @IsDateString()
  dueDate: string;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  fromAi?: boolean;
}

export class VerifyActionDto {
  @ApiProperty({ description: 'true = action validée ; false = à refaire (commentaire obligatoire)' })
  @IsBoolean()
  accepted: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000)
  comment?: string;
}

export class ListActionsQuery {
  @ApiPropertyOptional({ enum: ['mine', 'all'] })
  @IsOptional() @IsIn(['mine', 'all'])
  scope?: 'mine' | 'all';

  @ApiPropertyOptional({ enum: ['open', 'done', 'verified', 'overdue'] })
  @IsOptional() @IsIn(['open', 'done', 'verified', 'overdue'])
  status?: 'open' | 'done' | 'verified' | 'overdue';
}
