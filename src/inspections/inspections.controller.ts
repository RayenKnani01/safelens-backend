import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { MEDIA_RULES, MediaKind } from '../incidents/media/media.types';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import {
  ChecklistDto, CompleteInspectionDto, ListInspectionsQuery, PhotoDto, PlanInspectionDto, ScheduleDto, StartInspectionDto, UpdateScheduleDto,
} from './inspection.dto';
import { InspectionsService, PLANNER_ROLES } from './inspections.service';

@ApiTags('inspections')
@ApiBearerAuth()
@Controller()
export class InspectionsController {
  constructor(private readonly inspections: InspectionsService) {}

  @Get('checklists')
  checklists(@Query('all') all?: string) {
    return this.inspections.listChecklists(all === 'true');
  }

  @Roles(...PLANNER_ROLES)
  @Post('checklists')
  createChecklist(@CurrentUser() user: AuthUser, @Body() dto: ChecklistDto) {
    return this.inspections.createChecklist(user, dto);
  }

  @Roles(...PLANNER_ROLES)
  @Patch('checklists/:id')
  updateChecklist(@Param('id') id: string, @Body() dto: ChecklistDto) {
    return this.inspections.updateChecklist(id, dto);
  }

  @Roles(...PLANNER_ROLES)
  @Post('inspections')
  plan(@CurrentUser() user: AuthUser, @Body() dto: PlanInspectionDto) {
    return this.inspections.plan(user, dto);
  }

  /** Inspection lancée sur le terrain par l'inspecteur, sans planification. */
  @Post('inspections/start')
  start(@CurrentUser() user: AuthUser, @Body() dto: StartInspectionDto) {
    return this.inspections.start(user, dto);
  }

  @Roles(...PLANNER_ROLES)
  @Get('inspection-schedules')
  schedules() {
    return this.inspections.listSchedules();
  }

  @Roles(...PLANNER_ROLES)
  @Post('inspection-schedules')
  createSchedule(@CurrentUser() user: AuthUser, @Body() dto: ScheduleDto) {
    return this.inspections.createSchedule(user, dto);
  }

  @Roles(...PLANNER_ROLES)
  @Patch('inspection-schedules/:id')
  updateSchedule(@Param('id') id: string, @Body() dto: UpdateScheduleDto) {
    return this.inspections.setScheduleActive(id, dto.active);
  }

  /** Photo d'un point non conforme (champ « file » + itemKey). */
  @Post('inspections/:id/photos')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MEDIA_RULES[MediaKind.Photo].maxBytes, files: 1 } }))
  addPhoto(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: PhotoDto, @UploadedFile() file?: Express.Multer.File) {
    return this.inspections.addPhoto(user, id, dto.itemKey, file);
  }

  @Get('inspections/:id/photos/:photoId')
  async photo(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('photoId') photoId: string,
    @Res({ passthrough: true }) res: Response) {
    const p = await this.inspections.photo(user, id, photoId);
    res.set({ 'Content-Type': p.mimeType, 'Content-Length': String(p.size), 'Cache-Control': 'private, max-age=3600' });
    return new StreamableFile(p.stream);
  }

  /** Mes inspections (par défaut) ou toutes (scope=all). */
  @Get('inspections')
  list(@CurrentUser() user: AuthUser, @Query() q: ListInspectionsQuery) {
    return this.inspections.list(user, q);
  }

  @Get('inspections/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.inspections.get(user, id);
  }

  @Post('inspections/:id/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CompleteInspectionDto) {
    return this.inspections.complete(user, id, dto);
  }
}
