import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Counter, CounterSchema } from '../common/counter.schema';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { IncidentsController } from './incidents.controller';
import { Incident, IncidentSchema } from './incident.schema';
import { IncidentsService } from './incidents.service';
import { MediaController } from './media/media.controller';
import { AiDraftController } from './ai/ai-draft.controller';
import { AiDraftService } from './ai/ai-draft.service';
import { AiClientService } from '../ai/ai-client.service';
import { MediaService } from './media/media.service';
import { StorageService } from '../storage/storage.service';
import { TranscriptionService } from '../transcription/transcription.service';

@Module({
  imports: [
    SitesModule,
    UsersModule,
    MongooseModule.forFeature([
      { name: Incident.name, schema: IncidentSchema },
      { name: Counter.name, schema: CounterSchema },
    ]),
  ],
  controllers: [IncidentsController, MediaController, AiDraftController],
  providers: [IncidentsService, MediaService, StorageService, TranscriptionService, AiDraftService, AiClientService],
  exports: [IncidentsService],
})
export class IncidentsModule {}
