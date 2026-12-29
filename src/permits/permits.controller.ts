import { Body, Controller, Get, HttpCode, Param, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { MEDIA_RULES, MediaKind } from '../incidents/media/media.types';
import { ChecksDto, CloseDto, CommentDto, CreatePermitDto, GasTestDto, ListPermitsQuery, PermitPhotoDto, ReasonDto, RescheduleDto } from './permit.dto';
import { PermitPdfService } from './permit-pdf.service';
import { PermitsService, WORK_ROLES } from './permits.service';

@ApiTags('permits')
@ApiBearerAuth()
@Controller('permits')
export class PermitsController {
  constructor(private readonly permits: PermitsService, private readonly pdfs: PermitPdfService) {}

  /** Types de travaux, précautions à confirmer et limites de gaz. */
  @Get('types')
  types() {
    return this.permits.types();
  }

  /** Permis visibles : les miens et ceux de mes sites ; tous pour les superviseurs, HSE, administrateurs et direction. */
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: ListPermitsQuery) {
    return this.permits.list(user, q);
  }

  @Roles(...WORK_ROLES)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePermitDto) {
    return this.permits.create(user, dto);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.permits.get(user, id);
  }

  @Post(':id/approve') @HttpCode(200)
  approve(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CommentDto) {
    return this.permits.approve(user, id, dto.comment);
  }

  @Post(':id/reject') @HttpCode(200)
  reject(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ReasonDto) {
    return this.permits.reject(user, id, dto.reason);
  }

  @Post(':id/cancel') @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CommentDto) {
    return this.permits.cancel(user, id, dto.comment);
  }

  /** Déplace un permis pas encore commencé, par exemple à un moment moins chaud ou sans vent. */
  @Post(':id/reschedule') @HttpCode(200)
  reschedule(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: RescheduleDto) {
    return this.permits.reschedule(user, id, dto);
  }

  @Post(':id/gas-tests') @HttpCode(200)
  gasTest(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: GasTestDto) {
    return this.permits.addGasTest(user, id, dto);
  }

  @Post(':id/start') @HttpCode(200)
  start(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ChecksDto) {
    return this.permits.start(user, id, dto);
  }

  @Post(':id/suspend') @HttpCode(200)
  suspend(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ReasonDto) {
    return this.permits.suspend(user, id, dto.reason);
  }

  @Post(':id/resume') @HttpCode(200)
  resume(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CommentDto) {
    return this.permits.resume(user, id, dto.comment);
  }

  @Post(':id/hand-back') @HttpCode(200)
  handBack(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ChecksDto) {
    return this.permits.handBack(user, id, dto);
  }

  @Post(':id/close') @HttpCode(200)
  close(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CloseDto) {
    return this.permits.close(user, id, dto);
  }

  /** Photo avant ou après les travaux (champ « file » + stage). */
  @Post(':id/photos')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MEDIA_RULES[MediaKind.Photo].maxBytes, files: 1 } }))
  addPhoto(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: PermitPhotoDto, @UploadedFile() file?: Express.Multer.File) {
    return this.permits.addPhoto(user, id, dto.stage, file);
  }

  @Get(':id/photos/:photoId')
  async photo(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('photoId') photoId: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.permits.photo(user, id, photoId);
    res.set({ 'Content-Type': p.mimeType, 'Content-Length': String(p.size), 'Cache-Control': 'private, max-age=3600' });
    return new StreamableFile(p.stream);
  }

  /** Permis à afficher sur le chantier, avec un QR code vers son état en direct. */
  @Get(':id/pdf')
  async pdf(@CurrentUser() user: AuthUser, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const { buffer, filename } = await this.pdfs.render(user, id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${filename}"`, 'Content-Length': String(buffer.length) });
    return new StreamableFile(buffer);
  }
}
