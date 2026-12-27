import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { EmergenciesService, FIELD_ROLES } from './emergencies.service';
import { AnswerDto, CloseEmergencyDto, DetailsDto, PositionDto, SiteEmergencyDto, StartDto } from './emergency.dto';

@ApiTags('emergencies')
@ApiBearerAuth()
@Controller('emergencies')
export class EmergenciesController {
  constructor(private readonly emergencies: EmergenciesService) {}

  /** Alertes en cours qui me concernent. */
  @Get('active')
  active(@CurrentUser() user: AuthUser) {
    return this.emergencies.active(user);
  }

  /** Alertes terminées et exercices, les plus récents d'abord. */
  @Get()
  history(@CurrentUser() user: AuthUser) {
    return this.emergencies.history(user);
  }

  /** Qui sera appelé sur chaque site, et quels téléphones sonneront. */
  @Roles(Role.Supervisor, Role.HseManager, Role.Admin, Role.Viewer)
  @Get('sites')
  readiness(@CurrentUser() user: AuthUser) {
    return this.emergencies.readiness(user);
  }

  /** Point de rassemblement et numéro d'urgence d'un site. */
  @Roles(Role.Supervisor, Role.HseManager, Role.Admin)
  @Patch('sites/:siteId')
  updateSite(@CurrentUser() user: AuthUser, @Param('siteId') siteId: string, @Body() dto: SiteEmergencyDto) {
    return this.emergencies.updateSite(user, siteId, dto);
  }

  /** SOS, évacuation ou exercice. */
  @Roles(...FIELD_ROLES, Role.Admin)
  @Post()
  start(@CurrentUser() user: AuthUser, @Body() dto: StartDto) {
    return this.emergencies.start(user, dto);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.emergencies.get(user, id);
  }

  /** Ma réponse à l'appel. */
  @Post(':id/answer') @HttpCode(200)
  answer(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: AnswerDto) {
    return this.emergencies.answer(user, id, dto);
  }

  /** Réponse donnée par un responsable pour quelqu'un d'autre. */
  @Post(':id/people/:personId') @HttpCode(200)
  answerFor(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('personId') personId: string, @Body() dto: AnswerDto) {
    return this.emergencies.answerFor(user, id, personId, dto);
  }

  @Post(':id/position') @HttpCode(200)
  move(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: PositionDto) {
    return this.emergencies.move(user, id, dto);
  }

  @Post(':id/details') @HttpCode(200)
  describe(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: DetailsDto) {
    return this.emergencies.describe(user, id, dto);
  }

  @Post(':id/remind') @HttpCode(200)
  remind(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.emergencies.remind(user, id);
  }

  @Post(':id/close') @HttpCode(200)
  close(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CloseEmergencyDto) {
    return this.emergencies.close(user, id, dto);
  }
}
