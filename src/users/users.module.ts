import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MailModule } from '../mail/mail.module';
import { SecurityModule } from '../security/security.module';
import { SettingsModule } from '../settings/settings.module';
import { SitesModule } from '../sites/sites.module';
import { User, UserSchema } from './user.schema';
import { StorageService } from '../storage/storage.service';
import { ProfilePhotosService } from './profile-photos.service';
import { UserRightsService } from './user-rights.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]), SitesModule, SettingsModule, SecurityModule, MailModule],
  controllers: [UsersController],
  providers: [UsersService, UserRightsService, ProfilePhotosService, StorageService],
  exports: [UsersService, UserRightsService, ProfilePhotosService],
})
export class UsersModule {}
