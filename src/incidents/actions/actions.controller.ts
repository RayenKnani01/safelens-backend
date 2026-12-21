import {
  Body, Controller, Get, HttpCode, Param, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators';
import { UploadedFileLike } from '../media/media.service';
import { MAX_UPLOAD_BYTES } from '../media/media.types';
import { CreateActionDto, ListActionsQuery, VerifyActionDto } from './action.dto';
import { ACTION_MANAGER_ROLES, ActionsService } from './actions.service';

@ApiTags('actions')
@ApiBearerAuth()
@Controller()
export class ActionsController {
  constructor(private readonly actions: ActionsService) {}

  @Get('incidents/:id/actions')
  listForIncident(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.actions.listForIncident(user, id);
  }

  @Roles(...ACTION_MANAGER_ROLES)
  @Post('incidents/:id/actions')
  create(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CreateActionDto) {
    return this.actions.create(user, id, dto);
  }

  /** Mes actions (scope=mine, par défaut) ou toutes (scope=all, superviseur / HSE / direction). */
  @Get('actions')
  list(@CurrentUser() user: AuthUser, @Query() q: ListActionsQuery) {
    return this.actions.list(user, q);
  }

  @Get('actions/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.actions.get(user, id);
  }

  @Get('actions/:id/proof')
  async proof(@CurrentUser() user: AuthUser, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.actions.proof(user, id);
    res.set({ 'Content-Type': f.mimeType, 'Content-Length': String(f.size), 'Cache-Control': 'private, max-age=3600' });
    return new StreamableFile(f.stream);
  }

  /** Le responsable déclare l'action réalisée, avec une photo preuve (multipart « file ») et une note. */
  @Post('actions/:id/complete')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, note: { type: 'string' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  complete(@CurrentUser() user: AuthUser, @Param('id') id: string, @UploadedFile() file?: UploadedFileLike, @Body('note') note?: string) {
    return this.actions.complete(user, id, file, note);
  }

  @Roles(...ACTION_MANAGER_ROLES)
  @Post('actions/:id/verify')
  @HttpCode(200)
  verify(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: VerifyActionDto) {
    return this.actions.verify(user, id, dto);
  }
}
