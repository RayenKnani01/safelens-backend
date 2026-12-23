import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsEmail, IsEnum, IsIn, IsMongoId, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { Role } from '../../common/role.enum';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
const lower = () => Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value));

/** 8 à 72 caractères avec au moins une lettre et un chiffre (72 = limite de bcrypt). */
const NewPassword = () => (target: object, key: string) => {
  IsString()(target, key);
  MinLength(8, { message: 'Le mot de passe doit contenir au moins 8 caractères' })(target, key);
  MaxLength(72, { message: 'Le mot de passe est trop long' })(target, key);
  Matches(/^(?=.*\p{L})(?=.*\p{N}).*$/u, { message: 'Le mot de passe doit contenir une lettre et un chiffre' })(target, key);
};

/** Ce que l'application dit de l'appareil ; affiché dans la liste des connexions. */
export class DeviceDto {
  @IsOptional() @IsString() @MaxLength(60)
  deviceName?: string;

  @IsOptional() @IsIn(['web', 'mobile'])
  platform?: string;
}

export class LoginDto extends DeviceDto {
  @lower() @IsEmail({}, { message: 'Email invalide' })
  email: string;

  @IsString() @MinLength(1) @MaxLength(200)
  password: string;

  /** Reçu après un premier code : évite d'en redemander un sur cet appareil. */
  @IsOptional() @IsString() @MaxLength(200)
  deviceToken?: string;
}

export class VerifyLoginDto extends DeviceDto {
  @IsMongoId()
  challengeId: string;

  /** 6 chiffres, ou un code de secours. */
  @trim() @IsString() @Length(6, 12, { message: 'Code invalide' })
  code: string;
}

export class RegisterDto {
  @trim() @IsString() @Length(2, 120, { message: 'Saisissez votre nom complet' })
  fullName: string;

  @lower() @IsEmail({}, { message: 'Email invalide' })
  email: string;

  @NewPassword()
  password: string;

  /** Rôle souhaité ; l'administrateur décide. Le rôle administrateur ne se demande pas. */
  @ApiPropertyOptional({ enum: Role }) @IsOptional() @IsIn([Role.Inspector, Role.Supervisor, Role.HseManager, Role.Viewer])
  role?: Role;

  @IsOptional() @trim() @IsString() @MaxLength(300)
  note?: string;

  @IsOptional() @IsIn(['fr', 'ar', 'en'])
  language?: string;
}

export class CodeDto {
  @IsMongoId()
  challengeId: string;

  @trim() @Matches(/^\d{6}$/, { message: 'Le code a 6 chiffres' })
  code: string;
}

export class ResendDto {
  @IsMongoId()
  challengeId: string;
}

export class ForgotDto {
  @lower() @IsEmail({}, { message: 'Email invalide' })
  email: string;
}

export class ResetDto extends CodeDto {
  @NewPassword()
  password: string;
}

export class AcceptInviteDto {
  @lower() @IsEmail({}, { message: 'Email invalide' })
  email: string;

  @trim() @Matches(/^\d{6}$/, { message: 'Le code a 6 chiffres' })
  code: string;

  @NewPassword()
  password: string;
}

export class ChangePasswordDto {
  @IsString() @MaxLength(200)
  currentPassword: string;

  @NewPassword()
  newPassword: string;
}

export class UpdateMeDto {
  @IsOptional() @trim() @IsString() @Length(2, 120)
  fullName?: string;

  @IsOptional() @IsIn(['fr', 'ar', 'en'])
  language?: string;
}

export class ChangeEmailDto {
  @lower() @IsEmail({}, { message: 'Email invalide' })
  email: string;

  @IsString() @MaxLength(200)
  password: string;
}

export class PasswordDto {
  @IsString() @MaxLength(200)
  password: string;
}

export class TotpCodeDto {
  @trim() @Matches(/^\d{6}$/, { message: 'Le code a 6 chiffres' })
  code: string;
}

export class ApproveDto {
  @ApiPropertyOptional({ enum: Role }) @IsEnum(Role)
  role: Role;

  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(50) @IsMongoId({ each: true })
  siteIds?: string[];
}

export class RejectDto {
  @IsOptional() @trim() @IsString() @MaxLength(300)
  reason?: string;
}

export class InviteDto extends ApproveDto {
  @trim() @IsString() @Length(2, 120)
  fullName: string;

  @lower() @IsEmail({}, { message: 'Email invalide' })
  email: string;

  @IsOptional() @IsIn(['fr', 'ar', 'en'])
  language?: string;
}
