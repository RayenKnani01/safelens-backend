import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { SitesService } from './sites.service';

@ApiTags('sites')
@ApiBearerAuth()
@Controller('sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  /** Liste des sites (pour le choix sur carte). Avec ?lat&lng : du plus proche au plus loin. */
  @Get()
  @ApiQuery({ name: 'lat', required: false })
  @ApiQuery({ name: 'lng', required: false })
  list(@Query('lat') lat?: string, @Query('lng') lng?: string) {
    if (lat === undefined && lng === undefined) return this.sites.list();
    const p = { lat: Number(lat), lng: Number(lng) };
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) {
      throw new BadRequestException('Position invalide (lat, lng)');
    }
    return this.sites.list(p);
  }
}
