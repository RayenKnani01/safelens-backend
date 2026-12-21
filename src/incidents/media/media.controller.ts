import {
  Body,
  Controller, Delete, Get, HttpCode, Param, Post, Res, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators';
import { REPORTER_ROLES } from '../incident.enums';
import { MediaService, UploadedFileLike } from './media.service';
import { MAX_UPLOAD_BYTES } from './media.types';

@ApiTags('media')
@ApiBearerAuth()
@Controller('incidents/:id/media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  /** Photo (JPEG/PNG/WebP, 10 Mo) ou note vocale (M4A/AAC/MP3/WAV/OGG, 20 Mo). Champ multipart « file ». */
  @Roles(...REPORTER_ROLES)
  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: {
    file: { type: 'string', format: 'binary' },
    language: { type: 'string', enum: ['fr', 'ar', 'en'], description: 'Langue parlée (notes vocales) ; vide = automatique' },
  } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @UploadedFile() file?: UploadedFileLike,
    @Body('language') language?: string,
  ) {
    return this.media.upload(user, id, file, language);
  }

  @Get(':mediaId')
  async download(
    @CurrentUser() user: AuthUser, @Param('id') id: string, @Param('mediaId') mediaId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const f = await this.media.download(user, id, mediaId);
    res.set({ 'Content-Type': f.mimeType, 'Content-Length': String(f.size), 'Cache-Control': 'private, max-age=3600' });
    return new StreamableFile(f.stream);
  }

  @Roles(...REPORTER_ROLES)
  @Delete(':mediaId')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('mediaId') mediaId: string) {
    return this.media.remove(user, id, mediaId);
  }

  @Post(':mediaId/transcribe')
  @HttpCode(202)
  retranscribe(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('mediaId') mediaId: string) {
    return this.media.retranscribe(user, id, mediaId);
  }
}
