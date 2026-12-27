import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/decorators';
import { NotificationsService } from './notifications.service';
import { PhoneAlertsService } from './phone-alerts.service';

class PhoneAlertDto {
  @ApiProperty()
  @IsBoolean()
  enabled: boolean;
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

  /** Alertes quand l'application est fermée : état et canal ntfy de l'utilisateur. */
  @Get('phone')
  phone(@CurrentUser() user: AuthUser) {
    return this.phones.state(user.id);
  }

  @Post('phone')
  @HttpCode(200)
  setPhone(@CurrentUser() user: AuthUser, @Body() dto: PhoneAlertDto) {
    return this.phones.setEnabled(user.id, dto.enabled);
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
