import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { CloseSiteDto, CreateSiteDto, LayoutDto, UpdateSiteDto, ZoneDto } from '../sites/site.dto';
import { PLAN_MAX_BYTES, SiteBoardService } from './site-board.service';

const LEADS = [Role.Supervisor, Role.HseManager, Role.Admin];

@ApiTags('sites')
@ApiBearerAuth()
@Controller('sites')
export class SiteBoardController {
  constructor(private readonly board: SiteBoardService) {}

  @Roles(Role.Admin)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSiteDto) {
    return this.board.create(user, dto);
  }

  /** Note de sécurité de chaque site ouvert, mois par mois, avec les règles du calcul. */
  @Roles(...LEADS, Role.Viewer)
  @Get('scores')
  async scores(@Query('months') months?: string) {
    return { rules: this.board.rules(), sites: await this.board.scores(Number(months) || 6) };
  }

  /** Fiche : zones et repères avec leur place sur le plan. */
  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.board.get(user, id);
  }

  /** Page du site : incidents, actions, permis, météo, EPI, personnes et note. */
  @Get(':id/overview')
  overview(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.board.overview(user, id);
  }

  @Roles(Role.Admin)
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateSiteDto) {
    return this.board.update(user, id, dto);
  }

  /** Avant de fermer : ce qui l'empêche, et ce qui restera à finir. */
  @Roles(Role.Admin)
  @Get(':id/closing')
  closing(@Param('id') id: string) {
    return this.board.closing(id);
  }

  @Roles(Role.Admin)
  @Post(':id/close') @HttpCode(200)
  close(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CloseSiteDto) {
    return this.board.close(user, id, dto.reason);
  }

  @Roles(Role.Admin)
  @Post(':id/reopen') @HttpCode(200)
  reopen(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.board.reopen(user, id);
  }

  @Roles(...LEADS)
  @Post(':id/zones')
  addZone(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ZoneDto) {
    return this.board.addZone(user, id, dto);
  }

  @Roles(...LEADS)
  @Patch(':id/zones/:zoneId')
  updateZone(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('zoneId') zoneId: string, @Body() dto: ZoneDto) {
    return this.board.updateZone(user, id, zoneId, dto);
  }

  @Roles(...LEADS)
  @Delete(':id/zones/:zoneId')
  removeZone(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('zoneId') zoneId: string) {
    return this.board.removeZone(user, id, zoneId);
  }

  /** Image JPEG ou PNG. `v` change avec le plan : l'adresse peut alors être gardée pour de bon. */
  @Get(':id/plan')
  async plan(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('v') v: string | undefined, @Res({ passthrough: true }) res: Response) {
    const p = await this.board.openPlan(user, id);
    res.set({
      'Content-Type': p.mimeType, 'Content-Length': String(p.size), 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': v === p.version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    });
    return new StreamableFile(p.stream);
  }

  @Roles(...LEADS)
  @Post(':id/plan') @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: PLAN_MAX_BYTES, files: 1 } }))
  setPlan(@CurrentUser() user: AuthUser, @Param('id') id: string, @UploadedFile() file?: { buffer: Buffer }) {
    return this.board.setPlan(user, id, file);
  }

  @Roles(...LEADS)
  @Delete(':id/plan')
  removePlan(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.board.removePlan(user, id);
  }

  @Roles(...LEADS)
  @Put(':id/layout')
  layout(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: LayoutDto) {
    return this.board.setLayout(user, id, dto);
  }
}
