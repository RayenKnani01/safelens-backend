import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { SitesService } from './sites.service';

const SEE_CLOSED = [Role.Supervisor, Role.HseManager, Role.Admin, Role.Viewer];

@ApiTags('sites')
@ApiBearerAuth()
@Controller('sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  /** Liste des sites (pour le choix sur carte). Avec ?lat&lng : du plus proche au plus loin. */
  @Get()
  @ApiQuery({ name: 'lat', required: false })
  @ApiQuery({ name: 'lng', required: false })
  @ApiQuery({ name: 'all', required: false, description: '1 : sites fermés compris (encadrement)' })
  list(@CurrentUser() user: AuthUser, @Query('lat') lat?: string, @Query('lng') lng?: string, @Query('all') all?: string) {
    if (all === '1' && SEE_CLOSED.includes(user.role)) return this.sites.all();
    if (lat === undefined && lng === undefined) return this.sites.list();
    const p = { lat: Number(lat), lng: Number(lng) };
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) {
      throw new BadRequestException('Position invalide (lat, lng)');
    }
    return this.sites.list(p);
  }
}
