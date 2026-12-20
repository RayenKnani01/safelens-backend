import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Counter, CounterSchema } from '../common/counter.schema';
import { UsersModule } from '../users/users.module';
import { IncidentsController } from './incidents.controller';
import { Incident, IncidentSchema } from './incident.schema';
import { IncidentsService } from './incidents.service';

@Module({
  imports: [
    UsersModule,
    MongooseModule.forFeature([
      { name: Incident.name, schema: IncidentSchema },
      { name: Counter.name, schema: CounterSchema },
    ]),
  ],
  controllers: [IncidentsController],
  providers: [IncidentsService],
  exports: [IncidentsService],
})
export class IncidentsModule {}
