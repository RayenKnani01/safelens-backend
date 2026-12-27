import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Counter, CounterSchema } from '../common/counter.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { EmergenciesController } from './emergencies.controller';
import { EmergenciesService } from './emergencies.service';
import { Emergency, EmergencySchema } from './emergency.schema';

@Module({
  imports: [NotificationsModule, UsersModule, SitesModule, MongooseModule.forFeature([
    { name: Emergency.name, schema: EmergencySchema },
    { name: Counter.name, schema: CounterSchema },
  ])],
  controllers: [EmergenciesController],
  providers: [EmergenciesService],
  exports: [EmergenciesService],
})
export class EmergenciesModule {}
