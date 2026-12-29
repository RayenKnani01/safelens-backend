import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { PermitsService } from '../permits/permits.service';
import { SettingsService } from '../settings/settings.service';
import { WeatherAlertsService } from './weather-alerts.service';
import { CheckWeatherQuery, HeatChartQuery, ReplayDto } from './weather.dto';
import { WIND_STOP } from './weather.rules';
import { WeatherService } from './weather.service';

@ApiTags('weather')
@ApiBearerAuth()
@Controller('weather')
export class WeatherController {
  constructor(
    private readonly weather: WeatherService,
    private readonly alerts: WeatherAlertsService,
    private readonly permits: PermitsService,
    private readonly settings: SettingsService,
  ) {}

  /** Tous les sites : maintenant, et le pire de chacun des cinq prochains jours. `replay` : météo d'un jour passé, pour un essai. */
  @Get()
  async overview() {
    const sites = await this.weather.sitesWeather();
    return { ...(await this.state()), sites };
  }

  /** Alertes déjà envoyées. */
  @Get('alerts')
  history() {
    return this.alerts.history();
  }

  /** Dangers prévus pour des travaux, et un meilleur créneau s'il y en a un. */
  @Get('check')
  check(@Query() q: CheckWeatherQuery) {
    return this.weather.check(q.type, q.siteId, new Date(q.from), new Date(q.to));
  }

  /** Signalements pour 100 jours, selon la température maximale du jour. */
  @Get('heat')
  heat(@CurrentUser() user: AuthUser, @Query() q: HeatChartQuery) {
    return this.alerts.heatChart(user, q.months, q.siteId);
  }

  /** Un site heure par heure, avec les permis que la météo gêne. */
  @Get('sites/:id')
  async site(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const site = await this.weather.siteWeather(id);
    const permits = (await this.permits.list(user, { siteId: id, state: 'open' })).filter((p) => p.weather.length)
      .map((p) => ({ id: p.id, reference: p.reference, title: p.title, type: p.type, place: p.place, status: p.status, startAt: p.startAt, endAt: p.endAt, weather: p.weather, canMove: p.can.reschedule }));
    return { ...(await this.state()), ...site, permits };
  }

  /** Essai : rejoue la météo d'un vrai jour passé pendant une heure. Les alertes partent, marquées « ESSAI ». */
  @Roles(Role.Admin, Role.HseManager)
  @Post('replay') @HttpCode(200)
  async replay(@Body() dto: ReplayDto) {
    const replay = await this.weather.startReplay(dto.day);
    const sent = await this.alerts.sweep();
    return { replay, sent };
  }

  @Roles(Role.Admin, Role.HseManager)
  @Delete('replay') @HttpCode(204)
  stop() {
    this.weather.stopReplay();
  }

  private async state() {
    const { windLimit } = await this.settings.get();
    return { enabled: this.weather.enabled, updatedAt: this.weather.updated, fresh: this.weather.fresh(), replay: this.weather.replay, windLimit, windStop: Math.max(WIND_STOP, windLimit) };
  }
}
