import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { SitesModule } from '../sites/sites.module';
import { OpenMeteoClient } from './open-meteo.client';
import { WeatherService } from './weather.service';

/** Prévision des sites, utilisée par les permis et les signalements. Les alertes sont dans WeatherAlertsModule. */
@Module({
  imports: [SitesModule, SettingsModule],
  providers: [OpenMeteoClient, WeatherService],
  exports: [OpenMeteoClient, WeatherService],
})
export class WeatherModule {}
