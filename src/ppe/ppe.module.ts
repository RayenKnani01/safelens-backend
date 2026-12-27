import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IncidentsModule } from '../incidents/incidents.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { PpeExportService } from './ppe-export.service';
import { PpeController } from './ppe.controller';
import { PpeIssue, PpeIssueSchema, PpeStock, PpeStockSchema, PpeUnit, PpeUnitSchema } from './ppe.schema';
import { PpeService } from './ppe.service';

@Module({
  imports: [
    IncidentsModule, NotificationsModule, UsersModule, SitesModule,
    MongooseModule.forFeature([
      { name: PpeStock.name, schema: PpeStockSchema }, { name: PpeUnit.name, schema: PpeUnitSchema }, { name: PpeIssue.name, schema: PpeIssueSchema },
    ]),
  ],
  controllers: [PpeController],
  providers: [PpeService, PpeExportService],
  exports: [PpeService],
})
export class PpeModule {}
