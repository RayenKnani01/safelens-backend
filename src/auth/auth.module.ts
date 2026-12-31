import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SecurityModule } from '../security/security.module';
import { SettingsModule } from '../settings/settings.module';
import { UsersModule } from '../users/users.module';
import { LiveGateway } from '../live/live.gateway';
import { AccessService } from './access.service';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { AuthCode, AuthCodeSchema } from './auth-code.schema';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CodesService } from './codes.service';
import { JwtAuthGuard, RolesGuard } from './guards';
import { Session, SessionSchema, TrustedDevice, TrustedDeviceSchema } from './session.schema';
import { SessionsService } from './sessions.service';

@Module({
  imports: [
    UsersModule,
    MailModule,
    SecurityModule,
    SettingsModule,
    NotificationsModule,
    MongooseModule.forFeature([
      { name: AuthCode.name, schema: AuthCodeSchema },
      { name: Session.name, schema: SessionSchema },
      { name: TrustedDevice.name, schema: TrustedDeviceSchema },
    ]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('jwtSecret'),
        signOptions: { expiresIn: `${config.get<number>('jwtExpiresMinutes', 720)}m` },
      }),
    }),
  ],
  controllers: [AuthController, AccountsController],
  providers: [
    AuthService,
    AccountsService,
    CodesService,
    SessionsService,
    AccessService,
    LiveGateway,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AccountsService],
})
export class AuthModule {}
