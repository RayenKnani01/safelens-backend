import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Counter, CounterSchema } from '../common/counter.schema';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CorrectiveAction, ActionSchema } from './actions/action.schema';
import { ActionsController } from './actions/actions.controller';
import { ActionsService } from './actions/actions.service';
import { IncidentPdfService } from './pdf/incident-pdf.service';
import { IncidentsExportService } from './stats/incidents-export.service';
import { StatsService } from './stats/stats.service';
import { IncidentsController } from './incidents.controller';
import { Incident, IncidentSchema } from './incident.schema';
import { IncidentsService } from './incidents.service';
import { MediaController } from './media/media.controller';
import { AiDraftController, AutoEvacuationController } from './ai/ai-draft.controller';
import { EmergenciesModule } from '../emergencies/emergencies.module';
import { SettingsModule } from '../settings/settings.module';
import { AutoEvacuationService } from './ai/auto-evacuation.service';
import { AiDraftService } from './ai/ai-draft.service';
import { AiClientService } from '../ai/ai-client.service';
import { MediaService } from './media/media.service';
import { StorageService } from '../storage/storage.service';
import { WeatherModule } from '../weather/weather.module';
import { TranscriptionService } from '../transcription/transcription.service';

@Module({
  imports: [
    SitesModule,
    UsersModule,
    NotificationsModule,
    WeatherModule,
    EmergenciesModule,
    SettingsModule,
    MongooseModule.forFeature([
      { name: Incident.name, schema: IncidentSchema },
      { name: Counter.name, schema: CounterSchema },
      { name: CorrectiveAction.name, schema: ActionSchema },
    ]),
  ],
  controllers: [IncidentsController, MediaController, AiDraftController, AutoEvacuationController, ActionsController],
  providers: [IncidentsService, MediaService, StorageService, TranscriptionService, AiDraftService, AutoEvacuationService, AiClientService, ActionsService, IncidentPdfService, StatsService, IncidentsExportService],
  exports: [IncidentsService, StatsService, MongooseModule],
})
export class IncidentsModule {}
