import { BadRequestException, Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEmail, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { MailService } from '../mail/mail.service';
import { templates } from '../mail/mail.templates';
import { SettingsService } from './settings.service';

export class UpdateSettingsDto {
  @IsOptional() @IsInt() @Min(1) @Max(50)
  maxSitesPerUser?: number;

  @IsOptional() @IsBoolean()
  signupEnabled?: boolean;

  /** « etap.com.tn » ; un « @ » devant est accepté. */
  @Transform(({ value }) => (Array.isArray(value) ? value.map((v) => String(v).trim().toLowerCase().replace(/^@/, '')).filter(Boolean) : value))
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(20)
  @Matches(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, { each: true, message: 'Domaine invalide (exemple : etap.com.tn)' })
  allowedEmailDomains?: string[];

  /** Rafales, en km/h. 72 est la limite des grues à tour : on ne peut pas aller au-delà. */
  @IsOptional() @IsInt() @Min(20) @Max(72)
  windLimit?: number;

  @IsOptional() @IsBoolean()
  autoEvacuation?: boolean;

  @IsOptional() @IsInt() @Min(5) @Max(60)
  autoEvacuationDelay?: number;
}

export class TestMailDto {
  @IsEmail({}, { message: 'Email invalide' })
  to: string;
}

@ApiTags('settings')
@ApiBearerAuth()
@Roles(Role.Admin)
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly mail: MailService,
  ) {}

  /** `mail` : smtp (envoi réel), console (codes affichés dans la fenêtre du serveur) ou off. */
  @Get()
  async get() {
    return { ...(await this.settings.get()), mail: this.mail.mode };
  }

  /** Baisser le maximum ne retire aucun site : il s'applique à la prochaine modification d'un compte. */
  @Patch()
  async update(@Body() dto: UpdateSettingsDto) {
    return { ...(await this.settings.update(dto)), mail: this.mail.mode };
  }

  /** Vérifie que l'envoi d'e-mails marche vraiment. */
  @Post('test-mail') @HttpCode(204)
  async testMail(@Body() dto: TestMailDto) {
    this.mail.assertReady();
    if (!this.mail.canDeliver(dto.to)) throw new BadRequestException('Cette adresse ne peut pas recevoir d’e-mail.');
    await this.mail.send(dto.to, templates.test());
  }
}
