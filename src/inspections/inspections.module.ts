import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IncidentsModule } from '../incidents/incidents.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { ChecklistSchema, ChecklistTemplate, Inspection, InspectionSchema } from './inspection.schema';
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
    ]),
  ],
  controllers: [InspectionsController],
  providers: [InspectionsService],
})
export class InspectionsModule {}
