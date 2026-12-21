import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { ChecklistDto, CompleteInspectionDto, ListInspectionsQuery, PlanInspectionDto } from './inspection.dto';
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
