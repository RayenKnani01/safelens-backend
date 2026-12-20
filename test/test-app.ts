import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { JwtAuthGuard, RolesGuard } from '../src/auth/guards';
import { Counter } from '../src/common/counter.schema';
import config from '../src/config';
import { HealthController } from '../src/health/health.controller';
import { IncidentsController } from '../src/incidents/incidents.controller';
import { Incident } from '../src/incidents/incident.schema';
import { IncidentsService } from '../src/incidents/incidents.service';
import { setupApp } from '../src/setup';
import { User } from '../src/users/user.schema';
import { UsersController } from '../src/users/users.controller';
import { UsersService } from '../src/users/users.service';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MediaController } from '../src/incidents/media/media.controller';
import { MediaService } from '../src/incidents/media/media.service';
import { StorageService } from '../src/storage/storage.service';
import { TranscriptionResult, TranscriptionService } from '../src/transcription/transcription.service';
import { FakeModel } from './fake-model';

/** Faux service Whisper : renvoie un texte fixe, ou échoue. */
export class FakeTranscriber {
  enabled = true;
  calls = 0;
  fail = false;
  text = 'Fuite d’huile sur la pompe, zone B.';
  async transcribe(): Promise<TranscriptionResult> {
    this.calls++;
    await new Promise((r) => setTimeout(r, 5));
    if (this.fail) throw new Error('service indisponible');
    return { text: this.text, language: 'fr', duration: 3.2 };
  }
}

/** Application complète avec des modèles en mémoire (aucune base MongoDB). */
export async function createTestApp(opts: { storageDir?: string } = {}) {
  process.env.STORAGE_DIR = opts.storageDir ?? mkdtempSync(join(tmpdir(), 'safelens-test-'));
  const transcriber = new FakeTranscriber();
  const models = {
    users: new FakeModel<User>({ isActive: true, language: 'fr', siteId: null } as Partial<User>),
    incidents: new FakeModel<Incident>(() => ({ history: [], media: [], location: null, siteId: null, clientUuid: null }) as Partial<Incident>),
    counters: new FakeModel<Counter>(),
  };
  const ref = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [config], ignoreEnvFile: true }),
      JwtModule.register({ secret: 'test-secret', signOptions: { expiresIn: '1h' } }),
    ],
    controllers: [HealthController, AuthController, UsersController, IncidentsController, MediaController],
    providers: [
      UsersService,
      AuthService,
      IncidentsService,
      MediaService,
      StorageService,
      { provide: TranscriptionService, useValue: transcriber },
      { provide: getModelToken(User.name), useValue: models.users },
      { provide: getModelToken(Incident.name), useValue: models.incidents },
      { provide: getModelToken(Counter.name), useValue: models.counters },
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  }).compile();
  const app: INestApplication = ref.createNestApplication();
  setupApp(app, ['http://localhost:5173']);
  await app.init();
  return { app, models, transcriber, storageDir: process.env.STORAGE_DIR! };
}
