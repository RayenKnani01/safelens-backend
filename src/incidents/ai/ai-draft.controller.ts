import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators';
import { REPORTER_ROLES } from '../incident.enums';
import { IncidentsService } from '../incidents.service';
import { AcceptAiDraftDto, EvacuationDto } from './ai-draft.dto';
import { AiDraftService } from './ai-draft.service';
import { AutoEvacuationService } from './auto-evacuation.service';

@ApiTags('ai')
@ApiBearerAuth()
@Roles(...REPORTER_ROLES)
@Controller('incidents/:id/ai-draft')
export class AiDraftController {
  constructor(private readonly drafts: AiDraftService) {}

  /** Lance la détection + le rapport LLM. Suivre aiDraft.status dans GET /incidents/:id. */
  @Post()
  @HttpCode(202)
  start(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.drafts.start(user, id);
  }

  /** Copie dans l'incident les champs validés par l'inspecteur. */
  @Post('accept')
  @HttpCode(200)
  accept(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: AcceptAiDraftDto) {
    return this.drafts.accept(user, id, dto);
  }
}

@ApiTags('ai')
@ApiBearerAuth()
@Roles(...REPORTER_ROLES)
@Controller('incidents')
export class AutoEvacuationController {
  constructor(private readonly evacuation: AutoEvacuationService, private readonly incidents: IncidentsService) {}

  /** Mes rapports qui vont faire évacuer un site, ou qui attendent ma réponse. */
  @Get('evacuation/mine')
  async mine(@CurrentUser() user: AuthUser) {
    return Promise.all((await this.evacuation.mine(user)).map((id) => this.incidents.get(user, id)));
  }

  /** Annuler, lancer tout de suite, ou dire quel site évacuer. */
  @Post(':id/evacuation')
  @HttpCode(200)
  async decide(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: EvacuationDto) {
    await this.evacuation.decide(user, id, dto.action, dto.siteId);
    return this.incidents.get(user, id);
  }
}
