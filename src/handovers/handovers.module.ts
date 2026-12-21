import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiClientService } from '../ai/ai-client.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { SitesModule } from '../sites/sites.module';
import { StorageService } from '../storage/storage.service';
import { TranscriptionService } from '../transcription/transcription.service';
import { UsersModule } from '../users/users.module';
import { Handover, HandoverSchema } from './handover.schema';
import { HandoversController } from './handovers.controller';
import { HandoversService } from './handovers.service';

@Module({
  imports: [NotificationsModule, SitesModule, UsersModule, MongooseModule.forFeature([{ name: Handover.name, schema: HandoverSchema }])],
  controllers: [HandoversController],
  providers: [HandoversService, StorageService, TranscriptionService, AiClientService],
})
export class HandoversModule {}
