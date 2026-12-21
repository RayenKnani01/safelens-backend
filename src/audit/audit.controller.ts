import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { AuditQuery, AuditService } from './audit.service';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** Journal d'audit, le plus récent d'abord (administrateur, responsable HSE). */
  @Roles(Role.Admin, Role.HseManager)
  @Get()
  list(@Query() q: AuditQuery) {
    return this.audit.list(q);
  }
}
