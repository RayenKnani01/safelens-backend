import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EmergenciesModule } from '../emergencies/emergencies.module';
import { Emergency, EmergencySchema } from '../emergencies/emergency.schema';
import { IncidentsModule } from '../incidents/incidents.module';
import { InspectionsModule } from '../inspections/inspections.module';
import { Permit, PermitSchema } from '../permits/permit.schema';
import { PermitsModule } from '../permits/permits.module';
import { PpeModule } from '../ppe/ppe.module';
import { SitesModule } from '../sites/sites.module';
import { StorageService } from '../storage/storage.service';
import { UsersModule } from '../users/users.module';
import { WeatherModule } from '../weather/weather.module';
import { SiteBoardController } from './site-board.controller';
import { SiteBoardService } from './site-board.service';

/** Au-dessus des autres modules : la page d'un site les lit tous, aucun ne dépend d'elle. */
@Module({
  imports: [
    SitesModule, IncidentsModule, InspectionsModule, PermitsModule, PpeModule, UsersModule, WeatherModule, EmergenciesModule,
    MongooseModule.forFeature([{ name: Permit.name, schema: PermitSchema }, { name: Emergency.name, schema: EmergencySchema }]),
  ],
  controllers: [SiteBoardController],
  providers: [SiteBoardService, StorageService],
})
export class SiteBoardModule {}
