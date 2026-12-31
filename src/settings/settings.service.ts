import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { DEFAULT_WIND_LIMIT } from '../weather/weather.rules';
import { AppSettings, DEFAULT_EVACUATION_DELAY, DEFAULT_MAX_SITES } from './app-settings.schema';

export interface SettingsResponse {
  maxSitesPerUser: number;
  signupEnabled: boolean;
  allowedEmailDomains: string[];
  windLimit: number;
  autoEvacuation: boolean;
  autoEvacuationDelay: number;
}

@Injectable()
export class SettingsService {
  constructor(@InjectModel(AppSettings.name) private readonly settings: Model<AppSettings>) {}

  async get(): Promise<SettingsResponse> {
    const doc = await this.settings.findOne({ _id: 'app' }).exec();
    return {
      maxSitesPerUser: doc?.maxSitesPerUser ?? DEFAULT_MAX_SITES,
      signupEnabled: doc?.signupEnabled ?? true,
      allowedEmailDomains: [...(doc?.allowedEmailDomains ?? [])],
      windLimit: doc?.windLimit ?? DEFAULT_WIND_LIMIT,
      autoEvacuation: doc?.autoEvacuation ?? true,
      autoEvacuationDelay: doc?.autoEvacuationDelay ?? DEFAULT_EVACUATION_DELAY,
    };
  }

  async update(patch: Partial<SettingsResponse>): Promise<SettingsResponse> {
    const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    await this.settings.findOneAndUpdate({ _id: 'app' }, { $set: set }, { upsert: true }).exec();
    return this.get();
  }
}
