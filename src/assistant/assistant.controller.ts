import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { AssistantService } from './assistant.service';

class AskDto {
  @IsString() @MinLength(3) @MaxLength(500)
  question: string;
}

class MonthDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Mois attendu au format AAAA-MM' })
  month: string;
}

const READERS = [Role.Supervisor, Role.HseManager, Role.Viewer, Role.Admin];

@ApiTags('assistant')
@ApiBearerAuth()
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  /** Question en langage courant sur les incidents ; la réponse cite ses incidents sources. */
  @Roles(...READERS)
  @Post('ask')
  @HttpCode(200)
  ask(@CurrentUser() user: AuthUser, @Body() dto: AskDto) {
    return this.assistant.ask(user, dto.question);
  }

  @Roles(...READERS)
  @Get('monthly')
  list() {
    return this.assistant.listMonthly();
  }

  @Roles(...READERS)
  @Get('monthly/:month')
  get(@Param('month') month: string) {
    return this.assistant.getMonthly(month);
  }

  /** Rédige la synthèse du mois (responsable HSE, superviseur, admin). */
  @Roles(Role.HseManager, Role.Supervisor, Role.Admin)
  @Post('monthly')
  @HttpCode(200)
  generate(@CurrentUser() user: AuthUser, @Body() dto: MonthDto) {
    return this.assistant.generateMonthly(user, dto.month);
  }
}
