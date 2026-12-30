import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IncidentsModule } from '../incidents/incidents.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import {
  ChecklistSchema, ChecklistTemplate, Inspection, InspectionSchedule, InspectionScheduleSchema, InspectionSchema,
} from './inspection.schema';
import { StorageService } from '../storage/storage.service';
import { InspectionsController } from './inspections.controller';
import { InspectionsService } from './inspections.service';

@Module({
  imports: [
    IncidentsModule,
    NotificationsModule,
    UsersModule,
    SitesModule,
    MongooseModule.forFeature([
      { name: ChecklistTemplate.name, schema: ChecklistSchema },
      { name: Inspection.name, schema: InspectionSchema },
      { name: InspectionSchedule.name, schema: InspectionScheduleSchema },
    ]),
  ],
  controllers: [InspectionsController],
  providers: [InspectionsService, StorageService],
  exports: [MongooseModule],
})
export class InspectionsModule {}
