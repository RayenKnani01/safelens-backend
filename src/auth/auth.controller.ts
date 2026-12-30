import { Body, Controller, createParamDecorator, Delete, ExecutionContext, Get, HttpCode, Param, Patch, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Public } from '../common/decorators';
import { PHOTO_MAX_BYTES } from '../users/photo';
import { ProfilePhotosService } from '../users/profile-photos.service';
import { toUserResponse, UserDocument } from '../users/user.schema';
import { AuthService } from './auth.service';
import {
  AcceptInviteDto, ChangeEmailDto, ChangePasswordDto, CodeDto, DeviceDto, ForgotDto, LoginDto, PasswordDto, RegisterDto, ResendDto, ResetDto, TotpCodeDto, UpdateMeDto, VerifyLoginDto,
} from './dto/auth.dto';
import { ClientInfo, SessionsService } from './sessions.service';

type AuthedRequest = { userDoc: UserDocument; sid: string };

const client = (req: Request, d: DeviceDto = {}): ClientInfo => ({
  ip: req.ip ?? '', userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300), deviceName: d.deviceName, platform: d.platform,
});

/** Compte complet du jeton courant. */
const Me = createParamDecorator((_: unknown, ctx: ExecutionContext): UserDocument => ctx.switchToHttp().getRequest<AuthedRequest>().userDoc);
const Sid = createParamDecorator((_: unknown, ctx: ExecutionContext): string => ctx.switchToHttp().getRequest<AuthedRequest>().sid);

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly photos: ProfilePhotosService,
  ) {}

  /** Inscription ouverte ? domaines acceptés ? Pour les écrans de connexion. */
  @Public() @Get('options')
  options() {
    return this.auth.options();
  }

  /** Rend un jeton, ou `otpRequired` sur un nouvel appareil. */
  @Public() @Post('login') @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto, client(req, dto));
  }

  @Public() @Post('login/verify') @HttpCode(200)
  verifyLogin(@Body() dto: VerifyLoginDto, @Req() req: Request) {
    return this.auth.verifyLogin(dto, client(req, dto));
  }

  @Public() @Post('codes/resend') @HttpCode(200)
  resend(@Body() dto: ResendDto, @Req() req: Request) {
    return this.auth.resend(dto.challengeId, client(req));
  }

  /** Demande de compte : l'adresse est vérifiée par un code, puis un administrateur décide. */
  @Public() @Post('register') @HttpCode(202)
  register(@Body() dto: RegisterDto, @Req() req: Request) {
    return this.auth.register(dto, client(req));
  }

  @Public() @Post('register/verify') @HttpCode(200)
  verifyRegister(@Body() dto: CodeDto) {
    return this.auth.verifyRegister(dto.challengeId, dto.code);
  }

  /** Répond toujours pareil, que l'adresse ait un compte ou non. */
  @Public() @Post('password/forgot') @HttpCode(202)
  forgot(@Body() dto: ForgotDto, @Req() req: Request) {
    return this.auth.forgot(dto.email, client(req));
  }

  @Public() @Post('password/reset') @HttpCode(204)
  reset(@Body() dto: ResetDto) {
    return this.auth.reset(dto);
  }

  @Public() @Post('invitation/accept') @HttpCode(200)
  acceptInvite(@Body() dto: AcceptInviteDto, @Req() req: Request) {
    return this.auth.acceptInvite(dto, client(req));
  }

  @ApiBearerAuth() @Get('me')
  me(@Me() user: UserDocument) {
    return toUserResponse(user);
  }

  @ApiBearerAuth() @Patch('me')
  updateMe(@Me() user: UserDocument, @Body() dto: UpdateMeDto) {
    return this.auth.updateMe(user, dto);
  }

  /** Photo de profil (JPEG ou PNG, 3 Mo). Remplace la précédente. */
  @ApiBearerAuth() @Post('me/photo') @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: PHOTO_MAX_BYTES, files: 1 } }))
  async setPhoto(@Me() user: UserDocument, @UploadedFile() file?: Express.Multer.File) {
    return toUserResponse(await this.photos.set(user, file));
  }

  @ApiBearerAuth() @Delete('me/photo')
  async removePhoto(@Me() user: UserDocument) {
    return toUserResponse(await this.photos.remove(user));
  }

  @ApiBearerAuth() @Post('me/password') @HttpCode(204)
  changePassword(@Me() user: UserDocument, @Sid() sid: string, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user, dto.currentPassword, dto.newPassword, sid);
  }

  @ApiBearerAuth() @Post('me/email') @HttpCode(202)
  changeEmail(@Me() user: UserDocument, @Body() dto: ChangeEmailDto) {
    return this.auth.changeEmail(user, dto.email, dto.password);
  }

  @ApiBearerAuth() @Post('me/email/verify') @HttpCode(200)
  verifyEmail(@Me() user: UserDocument, @Body() dto: CodeDto) {
    return this.auth.verifyEmail(user, dto.challengeId, dto.code);
  }

  @ApiBearerAuth() @Post('me/totp/setup') @HttpCode(200)
  setupTotp(@Me() user: UserDocument, @Body() dto: PasswordDto) {
    return this.auth.setupTotp(user, dto.password);
  }

  @ApiBearerAuth() @Post('me/totp/enable') @HttpCode(200)
  enableTotp(@Me() user: UserDocument, @Sid() sid: string, @Body() dto: TotpCodeDto) {
    return this.auth.enableTotp(user, dto.code, sid);
  }

  @ApiBearerAuth() @Post('me/totp/disable') @HttpCode(204)
  disableTotp(@Me() user: UserDocument, @Body() dto: PasswordDto) {
    return this.auth.disableTotp(user, dto.password);
  }

  @ApiBearerAuth() @Get('me/sessions')
  listSessions(@Me() user: UserDocument, @Sid() sid: string) {
    return this.sessions.list(String(user._id), sid);
  }

  /** Déconnecte tous les autres appareils. */
  @ApiBearerAuth() @Delete('me/sessions') @HttpCode(204)
  closeOthers(@Me() user: UserDocument, @Sid() sid: string) {
    return this.sessions.closeAll(user._id, sid);
  }

  @ApiBearerAuth() @Delete('me/sessions/:sid') @HttpCode(204)
  closeSession(@Me() user: UserDocument, @Param('sid') sid: string) {
    return this.auth.closeSession(String(user._id), sid);
  }

  /** Se déconnecter garde l'appareil de confiance : pas de nouveau code la prochaine fois. */
  @ApiBearerAuth() @Post('logout') @HttpCode(204)
  async logout(@Me() user: UserDocument, @Sid() sid: string) {
    await this.sessions.close(String(user._id), sid, false);
  }
}
