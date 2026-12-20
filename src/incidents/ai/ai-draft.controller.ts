import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators';
import { REPORTER_ROLES } from '../incident.enums';
import { AcceptAiDraftDto } from './ai-draft.dto';
import { AiDraftService } from './ai-draft.service';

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
