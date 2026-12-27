import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { CheckUnitDto, CountDto, CreateUnitDto, GiveDto, PpeSiteQuery, ReceiveDto, RefuseDto, RequestDto, ReturnDto, StockMinDto } from './ppe.dto';
import { PpeExportService } from './ppe-export.service';
import { PpeService } from './ppe.service';

const FIELD = [Role.Inspector, Role.Supervisor, Role.HseManager];
const BOSS = [Role.Supervisor, Role.HseManager];

@ApiTags('ppe')
@ApiBearerAuth()
@Controller('ppe')
export class PpeController {
  constructor(private readonly ppe: PpeService, private readonly exporter: PpeExportService) {}

  /** EPI suivis, tailles, durées et contrôles. */
  @Get('catalog')
  catalog() {
    return this.ppe.catalog();
  }

  /** Stock, équipements contrôlés, demandes et remises en cours, signalements d'EPI manquants. */
  @Get('overview')
  overview(@CurrentUser() user: AuthUser, @Query() q: PpeSiteQuery) {
    return this.ppe.overview(user, q.siteId);
  }

  /** Mes EPI et mes demandes. */
  @Get('mine')
  mine(@CurrentUser() user: AuthUser) {
    return this.ppe.mine(user);
  }

  /** Liste de commande au format Excel. */
  @Roles(...BOSS, Role.Admin)
  @Get('order.xlsx')
  async order(@CurrentUser() user: AuthUser, @Query() q: PpeSiteQuery, @Res({ passthrough: true }) res: Response) {
    const { buffer, filename } = await this.exporter.xlsx(user, q.siteId);
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    return new StreamableFile(buffer);
  }

  @Roles(...BOSS) @Post('stock/receive') @HttpCode(200)
  receive(@CurrentUser() user: AuthUser, @Body() dto: ReceiveDto) {
    return this.ppe.receive(user, dto);
  }

  /** Un article et ses mouvements. */
  @Get('stock/:id')
  stock(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.ppe.stockDetail(user, id);
  }

  @Roles(...BOSS) @Patch('stock/:id')
  setMin(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: StockMinDto) {
    return this.ppe.setMin(user, id, dto.min);
  }

  @Roles(...BOSS) @Post('stock/:id/count') @HttpCode(200)
  count(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CountDto) {
    return this.ppe.count(user, id, dto);
  }

  @Roles(...FIELD) @Post('requests')
  request(@CurrentUser() user: AuthUser, @Body() dto: RequestDto) {
    return this.ppe.request(user, dto);
  }

  @Roles(...BOSS) @Post('requests/:id/refuse') @HttpCode(200)
  refuse(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: RefuseDto) {
    return this.ppe.refuse(user, id, dto.reason);
  }

  @Post('requests/:id/cancel') @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.ppe.cancel(user, id);
  }

  /** Remettre un EPI, en réponse à une demande ou directement. */
  @Roles(...BOSS) @Post('issues')
  give(@CurrentUser() user: AuthUser, @Body() dto: GiveDto) {
    return this.ppe.give(user, dto);
  }

  @Post('issues/:id/confirm') @HttpCode(200)
  confirm(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.ppe.confirm(user, id);
  }

  @Roles(...BOSS) @Post('issues/:id/return') @HttpCode(200)
  giveBack(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ReturnDto) {
    return this.ppe.giveBack(user, id, dto);
  }

  @Roles(...BOSS) @Post('units')
  createUnit(@CurrentUser() user: AuthUser, @Body() dto: CreateUnitDto) {
    return this.ppe.createUnit(user, dto);
  }

  @Roles(...BOSS) @Post('units/:id/checks') @HttpCode(200)
  check(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CheckUnitDto) {
    return this.ppe.checkUnit(user, id, dto);
  }
}
