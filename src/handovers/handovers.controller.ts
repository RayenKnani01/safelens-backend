import { Body, Controller, Get, HttpCode, Param, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { UploadedFileLike } from '../incidents/media/media.service';
import { MAX_UPLOAD_BYTES } from '../incidents/media/media.types';
import { HandoversService } from './handovers.service';

@ApiTags('handovers')
@ApiBearerAuth()
@Controller('handovers')
export class HandoversController {
  constructor(private readonly handovers: HandoversService) {}

  /** Dicter une passation de poste (multipart : file, siteId, language). */
  @Roles(Role.Inspector, Role.Supervisor, Role.HseManager)
  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, siteId: { type: 'string' }, language: { type: 'string' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  create(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file?: UploadedFileLike,
    @Body('siteId') siteId?: string,
    @Body('language') language?: string,
  ) {
    return this.handovers.create(user, file, siteId || undefined, language || undefined);
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('siteId') siteId?: string, @Query('limit') limit?: string) {
    return this.handovers.list(user, { siteId, limit: limit ? Number(limit) : undefined });
  }

  /** « J'ai lu » : l'équipe qui prend le poste confirme. */
  @Post(':id/ack')
  @HttpCode(200)
  ack(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.handovers.acknowledge(user, id);
  }

  @Get(':id/audio')
  async audio(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.handovers.audio(id);
    res.set({ 'Content-Type': f.mimeType, 'Content-Length': String(f.size) });
    return new StreamableFile(f.stream);
  }
}
