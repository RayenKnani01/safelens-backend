import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserDocument } from '../users/user.schema';
import { UsersService } from '../users/users.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async login(email: string, password: string) {
    const user = await this.users.findByEmail(email);
    if (!user || !(await UsersService.verify(password, user.passwordHash))) {
      throw new UnauthorizedException('Email ou mot de passe incorrect');
    }
    if (!user.isActive) throw new ForbiddenException('Compte désactivé');
    const accessToken = await this.jwt.signAsync({ sub: String(user._id), role: user.role });
    return {
      accessToken,
      tokenType: 'bearer',
      expiresIn: this.config.get<number>('jwtExpiresMinutes', 720) * 60,
    };
  }

  async changePassword(user: UserDocument, current: string, next: string) {
    if (!(await UsersService.verify(current, user.passwordHash))) {
      throw new BadRequestException('Mot de passe actuel incorrect');
    }
    await this.users.setPassword(user, next);
  }
}
