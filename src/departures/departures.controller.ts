import { Body, Controller, Delete, Get, HttpCode, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsMongoId, IsOptional } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { DeparturesService } from './departures.service';

export class DeleteUserDto {
  /** Personne qui reprend les actions et les inspections en cours. */
  @IsOptional() @IsMongoId()
  successorId?: string;
}

@ApiTags('users')
@ApiBearerAuth()
@Roles(Role.Admin)
@Controller('users')
export class DeparturesController {
  constructor(private readonly departures: DeparturesService) {}

  /** Ce que la suppression de ce compte entraîne, à montrer avant de confirmer. */
  @Get(':id/departure')
  preview(@Param('id') id: string) {
    return this.departures.preview(id);
  }

  @Delete(':id') @HttpCode(204)
  remove(@CurrentUser() admin: AuthUser, @Param('id') id: string, @Body() dto: DeleteUserDto) {
    return this.departures.remove(admin.id, id, dto?.successorId);
  }
}
