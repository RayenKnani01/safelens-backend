import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersModule } from '../users/users.module';
import { Notification, NotificationSchema } from './notification.schema';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PhoneAlertsService } from './phone-alerts.service';
import { PushDevice, PushDeviceSchema, PushKeys, PushKeysSchema } from './push.schema';
import { PushSender } from './push-sender.service';

@Module({
  imports: [UsersModule, MongooseModule.forFeature([
    { name: Notification.name, schema: NotificationSchema },
    { name: PushDevice.name, schema: PushDeviceSchema },
    { name: PushKeys.name, schema: PushKeysSchema },
  ])],
  controllers: [NotificationsController],
  providers: [NotificationsService, PhoneAlertsService, PushSender],
  exports: [NotificationsService, PhoneAlertsService],
})
export class NotificationsModule {}
