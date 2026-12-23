import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppSettings, DEFAULT_MAX_SITES } from './app-settings.schema';

export interface SettingsResponse {
  maxSitesPerUser: number;
}

@Injectable()
export class SettingsService {
  constructor(@InjectModel(AppSettings.name) private readonly settings: Model<AppSettings>) {}

  async get(): Promise<SettingsResponse> {
    const doc = await this.settings.findOne({ _id: 'app' }).exec();
    return { maxSitesPerUser: doc?.maxSitesPerUser ?? DEFAULT_MAX_SITES };
  }

  async update(patch: Partial<SettingsResponse>): Promise<SettingsResponse> {
    await this.settings.findOneAndUpdate({ _id: 'app' }, { $set: patch }, { upsert: true }).exec();
    return this.get();
  }
}
