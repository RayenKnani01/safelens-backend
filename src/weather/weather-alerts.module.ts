import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IncidentsModule } from '../incidents/incidents.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PermitsModule } from '../permits/permits.module';
import { SettingsModule } from '../settings/settings.module';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { WeatherAlertsService } from './weather-alerts.service';
import { WeatherController } from './weather.controller';
import { WeatherModule } from './weather.module';
import { WeatherHistory, WeatherHistorySchema, WeatherNotice, WeatherNoticeSchema } from './weather.schema';

@Module({
  imports: [WeatherModule, PermitsModule, IncidentsModule, NotificationsModule, UsersModule, SitesModule, SettingsModule, MongooseModule.forFeature([
    { name: WeatherNotice.name, schema: WeatherNoticeSchema },
    { name: WeatherHistory.name, schema: WeatherHistorySchema },
  ])],
  controllers: [WeatherController],
  providers: [WeatherAlertsService],
})
export class WeatherAlertsModule {}
