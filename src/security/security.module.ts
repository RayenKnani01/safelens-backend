import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Throttle, ThrottleSchema } from './throttle.schema';
import { ThrottleService } from './throttle.service';

@Module({
  imports: [MongooseModule.forFeature([{ name: Throttle.name, schema: ThrottleSchema }])],
  providers: [ThrottleService],
  exports: [ThrottleService],
})
export class SecurityModule {}
