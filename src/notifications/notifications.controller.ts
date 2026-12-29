import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDefined, IsOptional, IsString, Matches, MaxLength, Validate, ValidateNested, ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/decorators';
import { NotificationsService } from './notifications.service';
import { PhoneAlertsService } from './phone-alerts.service';
import { isPushEndpoint } from './push-sender.service';

@ValidatorConstraint({ name: 'pushEndpoint' })
class PushEndpoint implements ValidatorConstraintInterface {
  validate = (v: unknown) => typeof v === 'string' && isPushEndpoint(v);
  defaultMessage = () => "Cette adresse n'est pas celle d'un service d'alertes connu";
}

/** Clés de l'abonnement, en base64url : un point de la courbe P-256 (65 octets) et un secret (16 octets). */
class PushKeysDto {
  @ApiProperty()
  @Matches(/^B[A-Za-z0-9_-]{86}=?$/, { message: 'Clé du téléphone invalide' })
  p256dh: string;

  @ApiProperty()
  @Matches(/^[A-Za-z0-9_-]{22}(==)?$/, { message: 'Clé du téléphone invalide' })
  auth: string;
}

class PushDeviceDto {
  @ApiProperty()
  @MaxLength(1000)
  @Validate(PushEndpoint)
  endpoint: string;

  @ApiProperty()
  @IsDefined()
  @ValidateNested()
  @Type(() => PushKeysDto)
  keys: PushKeysDto;

  @ApiPropertyOptional({ description: 'Modèle du téléphone' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService, private readonly phones: PhoneAlertsService) {}

  /** Mes 50 dernières notifications et le nombre de non lues. [app] : demandé par l'application mobile, ouverte. */
  @Get()
  list(@CurrentUser() user: AuthUser, @Query('app') app?: string) {
    if (app === '1') this.phones.seen(user.id);
    return this.notifications.list(user.id);
  }

  /** L'application mobile passe en arrière-plan. */
  @Post('away')
  @HttpCode(204)
  away(@CurrentUser() user: AuthUser) {
    this.phones.away(user.id);
  }

  /** Alertes quand l'application est fermée : page à ajouter à l'écran d'accueil et téléphones reliés. */
  @Get('phone')
  phone(@CurrentUser() user: AuthUser) {
    return this.phones.state(user.id);
  }

  /** Relie un téléphone, avec l'abonnement donné par la page « Alertes ». */
  @Post('phone/devices')
  @HttpCode(200)
  linkPhone(@CurrentUser() user: AuthUser, @Body() dto: PushDeviceDto) {
    return this.phones.link(user.id, dto);
  }

  @Delete('phone/devices/:id')
  unlinkPhone(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.phones.unlink(user.id, id);
  }

  @Post('phone/test')
  @HttpCode(200)
  testPhone(@CurrentUser() user: AuthUser) {
    return this.phones.test(user.id);
  }

  @Post('read-all')
  @HttpCode(200)
  async readAll(@CurrentUser() user: AuthUser) {
    return { updated: await this.notifications.markAllRead(user.id) };
  }

  @Post(':id/read')
  @HttpCode(204)
  read(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.notifications.markRead(user.id, id);
  }
}
