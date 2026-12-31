import { Body, Controller, Delete, Get, HttpCode, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsMongoId, IsOptional } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { MANAGERS, UserRightsService } from '../users/user-rights.service';
import { DeparturesService } from './departures.service';

export class DeleteUserDto {
  /** Personne qui reprend les actions et les inspections en cours. */
  @IsOptional() @IsMongoId()
  successorId?: string;
}

@ApiTags('users')
@ApiBearerAuth()
@Roles(...MANAGERS)
@Controller('users')
export class DeparturesController {
  constructor(private readonly departures: DeparturesService, private readonly rights: UserRightsService) {}

  /** Ce que la suppression de ce compte entraîne, à montrer avant de confirmer. */
  @Get(':id/departure')
  async preview(@CurrentUser() me: AuthUser, @Param('id') id: string) {
    await this.rights.target(me, id, 'remove');
    return this.departures.preview(id);
  }

  @Delete(':id') @HttpCode(204)
  async remove(@CurrentUser() me: AuthUser, @Param('id') id: string, @Body() dto: DeleteUserDto) {
    await this.rights.target(me, id, 'remove');
    return this.departures.remove(me.id, id, dto?.successorId);
  }
}
