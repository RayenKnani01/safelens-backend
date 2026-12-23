import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { SettingsService } from './settings.service';

export class UpdateSettingsDto {
  @IsOptional() @IsInt() @Min(1) @Max(50)
  maxSitesPerUser?: number;
}

@ApiTags('settings')
@ApiBearerAuth()
@Roles(Role.Admin)
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  get() {
    return this.settings.get();
  }

  /** Baisser le maximum ne retire aucun site : il s'applique à la prochaine modification d'un compte. */
  @Patch()
  update(@Body() dto: UpdateSettingsDto) {
    return this.settings.update(dto);
  }
}
