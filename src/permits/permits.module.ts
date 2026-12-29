import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IncidentsModule } from '../incidents/incidents.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SitesModule } from '../sites/sites.module';
import { StorageService } from '../storage/storage.service';
import { UsersModule } from '../users/users.module';
import { WeatherModule } from '../weather/weather.module';
import { PermitPdfService } from './permit-pdf.service';
import { Permit, PermitSchema } from './permit.schema';
import { PermitsController } from './permits.controller';
import { PermitsService } from './permits.service';

@Module({
  imports: [WeatherModule, IncidentsModule, NotificationsModule, UsersModule, SitesModule, MongooseModule.forFeature([{ name: Permit.name, schema: PermitSchema }])],
  controllers: [PermitsController],
  providers: [PermitsService, PermitPdfService, StorageService],
  exports: [PermitsService],
})
export class PermitsModule {}
