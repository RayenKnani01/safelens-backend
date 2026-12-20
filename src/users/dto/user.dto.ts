import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsEnum, IsIn, IsMongoId, IsOptional, IsString, Length, MaxLength, MinLength } from 'class-validator';
import { Role } from '../../common/role.enum';

export class CreateUserDto {
  @IsString() @Length(2, 120)
  fullName: string;

  @IsEmail({}, { message: 'Email invalide' })
  email: string;

  @IsString() @MinLength(8, { message: 'Le mot de passe doit contenir au moins 8 caractères' }) @MaxLength(72)
  password: string;

  @ApiPropertyOptional({ enum: Role }) @IsOptional() @IsEnum(Role)
  role?: Role;

  @IsOptional() @IsMongoId()
  siteId?: string;

  @IsOptional() @IsIn(['fr', 'ar', 'en'])
  language?: string;
}

export class UpdateUserDto {
  @IsOptional() @IsString() @Length(2, 120)
  fullName?: string;

  @ApiPropertyOptional({ enum: Role }) @IsOptional() @IsEnum(Role)
  role?: Role;

  @IsOptional() @IsMongoId()
  siteId?: string;

  @IsOptional() @IsIn(['fr', 'ar', 'en'])
  language?: string;

  @IsOptional() @IsBoolean()
  isActive?: boolean;
}
