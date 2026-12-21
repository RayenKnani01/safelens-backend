import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiClientService } from '../ai/ai-client.service';
import { IncidentsModule } from '../incidents/incidents.module';
import { SitesModule } from '../sites/sites.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { MonthlyReport, MonthlyReportSchema } from './monthly-report.schema';

@Module({
  imports: [IncidentsModule, SitesModule, MongooseModule.forFeature([{ name: MonthlyReport.name, schema: MonthlyReportSchema }])],
  controllers: [AssistantController],
  providers: [AssistantService, AiClientService],
})
export class AssistantModule {}
