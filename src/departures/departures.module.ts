import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { ActionSchema, CorrectiveAction } from '../incidents/actions/action.schema';
import { Incident, IncidentSchema } from '../incidents/incident.schema';
import { Inspection, InspectionSchedule, InspectionScheduleSchema, InspectionSchema } from '../inspections/inspection.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { Permit, PermitSchema } from '../permits/permit.schema';
import { PpeIssue, PpeIssueSchema } from '../ppe/ppe.schema';
import { UsersModule } from '../users/users.module';
import { DeparturesController } from './departures.controller';
import { DeparturesService } from './departures.service';

/** À part des autres : il relie les comptes à tout ce qui peut être confié à une personne. */
@Module({
  imports: [
    AuthModule, UsersModule, NotificationsModule,
    MongooseModule.forFeature([
      { name: Incident.name, schema: IncidentSchema },
      { name: CorrectiveAction.name, schema: ActionSchema },
      { name: Inspection.name, schema: InspectionSchema },
      { name: InspectionSchedule.name, schema: InspectionScheduleSchema },
      { name: Permit.name, schema: PermitSchema },
      { name: PpeIssue.name, schema: PpeIssueSchema },
    ]),
  ],
  controllers: [DeparturesController],
  providers: [DeparturesService],
})
export class DeparturesModule {}
