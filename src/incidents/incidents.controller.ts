import { isValidObjectId } from 'mongoose';
import { BadRequestException, Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { CreateIncidentDto, IncidentZoneDto, ListIncidentsQuery, TransitionDto, UpdateIncidentDto } from './dto/incident.dto';
import { REPORTER_ROLES } from './incident.enums';
import { IncidentsService } from './incidents.service';
import { IncidentPdfService } from './pdf/incident-pdf.service';
import { IncidentsExportService } from './stats/incidents-export.service';
import { StatsService } from './stats/stats.service';

@ApiTags('incidents')
@ApiBearerAuth()
@Controller('incidents')
export class IncidentsController {
  constructor(
    private readonly incidents: IncidentsService,
    private readonly pdf: IncidentPdfService,
    private readonly stats: StatsService,
    private readonly exporter: IncidentsExportService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListIncidentsQuery) {
    return this.incidents.list(user, query);
  }

  /** Indicateurs HSE : tendance mensuelle, répartitions, délais, actions en retard. */
  @Get('stats/overview')
  overview(@CurrentUser() user: AuthUser, @Query('months') months?: string, @Query('siteId') siteId?: string) {
    if (siteId && !isValidObjectId(siteId)) throw new BadRequestException('siteId invalide');
    return this.stats.overview(user, { months: months ? Number(months) || 6 : 6, siteId });
  }

  /** Export Excel de la liste (mêmes filtres que GET /incidents) avec les actions correctives. */
  @Get('export.xlsx')
  async exportXlsx(@CurrentUser() user: AuthUser, @Query() query: ListIncidentsQuery, @Res({ passthrough: true }) res: Response) {
    const { buffer, filename } = await this.exporter.xlsx(user, query);
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(buffer.length),
    });
    return new StreamableFile(buffer);
  }

  /** Incidents (hors brouillons) regroupés par site, pour la carte du tableau de bord. */
  @Get('stats/by-site')
  bySite(@CurrentUser() user: AuthUser) {
    return this.incidents.bySite(user);
  }

  /** Fiche d'incident officielle (PDF). */
  @Get(':id/pdf')
  async exportPdf(@CurrentUser() user: AuthUser, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const { buffer, filename } = await this.pdf.render(user, id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${filename}"`, 'Content-Length': String(buffer.length) });
    return new StreamableFile(buffer);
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

  /** Préciser la zone d'un rapport déjà envoyé. */
  @Roles(Role.Supervisor, Role.HseManager, Role.Admin)
  @Patch(':id/zone')
  setZone(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: IncidentZoneDto) {
    return this.incidents.setZone(user, id, dto.zoneId ?? null);
  }

  @Post(':id/transitions')
  @HttpCode(200)
  transition(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: TransitionDto) {
    return this.incidents.transition(user, id, dto);
  }
}
