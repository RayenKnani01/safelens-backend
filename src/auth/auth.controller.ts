import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators';
import { toUserResponse, UserDocument } from '../users/user.schema';
import { AuthService } from './auth.service';
import { ChangePasswordDto, LoginDto } from './dto/auth.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto.email, dto.password);
  }

  @ApiBearerAuth()
  @Get('me')
  me(@Req() req: { userDoc: UserDocument }) {
    return toUserResponse(req.userDoc);
  }

  @ApiBearerAuth()
  @Post('me/password')
  @HttpCode(204)
  async changePassword(@Req() req: { userDoc: UserDocument }, @Body() dto: ChangePasswordDto) {
    await this.auth.changePassword(req.userDoc, dto.currentPassword, dto.newPassword);
  }
}
