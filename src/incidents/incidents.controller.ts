import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { CreateIncidentDto, ListIncidentsQuery, TransitionDto, UpdateIncidentDto } from './dto/incident.dto';
import { REPORTER_ROLES } from './incident.enums';
import { IncidentsService } from './incidents.service';

@ApiTags('incidents')
@ApiBearerAuth()
@Controller('incidents')
export class IncidentsController {
  constructor(private readonly incidents: IncidentsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListIncidentsQuery) {
    return this.incidents.list(user, query);
  }

  /** Incidents (hors brouillons) regroupés par site, pour la carte du tableau de bord. */
  @Get('stats/by-site')
  bySite(@CurrentUser() user: AuthUser) {
    return this.incidents.bySite(user);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.incidents.get(user, id);
  }

  /** 201 = créé ; 200 = déjà reçu (même clientUuid, renvoi hors ligne). */
  @Roles(...REPORTER_ROLES)
  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateIncidentDto, @Res({ passthrough: true }) res: Response) {
    const { incident, created } = await this.incidents.create(user, dto);
    res.status(created ? 201 : 200);
    return incident;
  }

  @Roles(...REPORTER_ROLES)
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateIncidentDto) {
    return this.incidents.update(user, id, dto);
  }

  @Post(':id/transitions')
  @HttpCode(200)
  transition(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: TransitionDto) {
    return this.incidents.transition(user, id, dto);
  }
}
