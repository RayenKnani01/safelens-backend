import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersModule } from '../users/users.module';
import { Notification, NotificationSchema } from './notification.schema';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PhoneAlert, PhoneAlertSchema } from './phone-alert.schema';
import { PhoneAlertsService } from './phone-alerts.service';

@Module({
  imports: [UsersModule, MongooseModule.forFeature([
    { name: Notification.name, schema: NotificationSchema },
    { name: PhoneAlert.name, schema: PhoneAlertSchema },
  ])],
  controllers: [NotificationsController],
  providers: [NotificationsService, PhoneAlertsService],
  exports: [NotificationsService, PhoneAlertsService],
})
export class NotificationsModule {}
