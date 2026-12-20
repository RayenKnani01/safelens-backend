// API réelle avec une base en mémoire (sans MongoDB) — pour développer le web/mobile hors ligne.
// npm run start:mem   (données perdues à l'arrêt)
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { JwtAuthGuard, RolesGuard } from '../src/auth/guards';
import { Role } from '../src/common/role.enum';
import config from '../src/config';
import { HealthController } from '../src/health/health.controller';
import { setupApp } from '../src/setup';
import { User } from '../src/users/user.schema';
import { UsersController } from '../src/users/users.controller';
import { UsersService } from '../src/users/users.service';
import { FakeModel } from './fake-model';

(async () => {
  const model = new FakeModel<User>({ isActive: true, language: 'fr', siteId: null } as Partial<User>);
  const ref = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true, load: [config], ignoreEnvFile: true }),
      JwtModule.register({ secret: 's', signOptions: { expiresIn: '1h' } })],
    controllers: [HealthController, AuthController, UsersController],
    providers: [UsersService, AuthService, { provide: getModelToken(User.name), useValue: model },
      { provide: APP_GUARD, useClass: JwtAuthGuard }, { provide: APP_GUARD, useClass: RolesGuard }],
  }).compile();
  const app = ref.createNestApplication(); setupApp(app, ['http://localhost:5173']);
  const users = app.get(UsersService);
  await users.create({ fullName: 'Administrateur SafeLens', email: 'admin@safelens.tn', password: 'Admin@2026', role: Role.Admin });
  for (const [n, e, r] of [['Inspecteur Démo','inspecteur@safelens.tn',Role.Inspector],['Superviseur Démo','superviseur@safelens.tn',Role.Supervisor],['Responsable HSE Démo','hse@safelens.tn',Role.HseManager],['Direction Démo','direction@safelens.tn',Role.Viewer]] as [string,string,Role][])
    await users.create({ fullName: n, email: e, password: 'Demo@2026', role: r });
  await app.listen(3000); console.log('up');
})();
