import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { OfflineService } from './offline.service';

@ApiTags('offline')
@ApiBearerAuth()
@Controller('offline')
export class OfflineController {
  constructor(private readonly offline: OfflineService) {}

  /** Modèles de parole à garder sur le téléphone. */
  @Get('voice')
  voice() {
    return this.offline.voice();
  }

  /** Un fichier d'un modèle. L'en-tête Range permet de reprendre un téléchargement coupé. */
  @Get('voice/:pack/:file')
  file(@Param('pack') pack: string, @Param('file') file: string, @Res() res: Response) {
    res.type('application/octet-stream').sendFile(this.offline.file(pack, file));
  }
}
