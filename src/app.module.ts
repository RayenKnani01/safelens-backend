import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from './auth/auth.module';
import config from './config';
import { HealthController } from './health/health.controller';
import { AssistantModule } from './assistant/assistant.module';
import { AuditModule } from './audit/audit.module';
import { DeparturesModule } from './departures/departures.module';
import { EmergenciesModule } from './emergencies/emergencies.module';
import { HandoversModule } from './handovers/handovers.module';
import { InspectionsModule } from './inspections/inspections.module';
import { LiveModule } from './live/live.module';
import { NotificationsModule } from './notifications/notifications.module';
import { IncidentsModule } from './incidents/incidents.module';
import { OfflineModule } from './offline/offline.module';
import { PermitsModule } from './permits/permits.module';
import { PpeModule } from './ppe/ppe.module';
import { SettingsModule } from './settings/settings.module';
import { SiteBoardModule } from './site-board/site-board.module';
import { SitesModule } from './sites/sites.module';
import { WeatherAlertsModule } from './weather/weather-alerts.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [config] }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (c: ConfigService) => ({ uri: c.getOrThrow<string>('mongodbUri') }),
    }),
    LiveModule,
    SettingsModule,
    SitesModule,
    UsersModule,
    AuthModule,
    IncidentsModule,
    NotificationsModule,
    InspectionsModule,
    HandoversModule,
    PermitsModule,
    PpeModule,
    SiteBoardModule,
    OfflineModule,
    EmergenciesModule,
    WeatherAlertsModule,
    DeparturesModule,
    AssistantModule,
    AuditModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
