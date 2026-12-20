import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from './auth/auth.module';
import config from './config';
import { HealthController } from './health/health.controller';
import { IncidentsModule } from './incidents/incidents.module';
import { Site, SiteSchema } from './sites/site.schema';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [config] }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (c: ConfigService) => ({ uri: c.getOrThrow<string>('mongodbUri') }),
    }),
    MongooseModule.forFeature([{ name: Site.name, schema: SiteSchema }]),
    UsersModule,
    AuthModule,
    IncidentsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
