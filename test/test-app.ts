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
import { FakeModel } from './fake-model';

/** Application complète avec des modèles en mémoire (aucune base MongoDB). */
export async function createTestApp() {
  const models = {
    users: new FakeModel<User>({ isActive: true, language: 'fr', siteId: null } as Partial<User>),
    incidents: new FakeModel<Incident>(() => ({ history: [], location: null, siteId: null, clientUuid: null }) as Partial<Incident>),
    counters: new FakeModel<Counter>(),
  };
  const ref = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [config], ignoreEnvFile: true }),
      JwtModule.register({ secret: 'test-secret', signOptions: { expiresIn: '1h' } }),
    ],
    controllers: [HealthController, AuthController, UsersController, IncidentsController],
    providers: [
      UsersService,
      AuthService,
      IncidentsService,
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
  return { app, models };
}
