/**
 * Dépannage : donne un mot de passe provisoire à un compte dont l'adresse ne reçoit pas d'e-mail
 * (par exemple admin@safelens.tn), lève son blocage et retire l'application d'authentification.
 *   npm run reset-password -- admin@safelens.tn
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { ThrottleService } from '../security/throttle.service';
import { randomToken } from '../auth/crypto';
import { SessionsService } from '../auth/sessions.service';
import { UsersService } from '../users/users.service';

async function run() {
  const email = process.argv[2];
  if (!email) throw new Error('Usage : npm run reset-password -- adresse@exemple.tn');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const users = app.get(UsersService);
    const user = await users.findByEmail(email);
    if (!user) throw new Error(`Aucun compte pour ${email}`);
    const password = `${randomToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 11)}7a`;
    await users.setPassword(user, password);
    await users.patch(user._id, { totpEnabledAt: null, totpSecret: '', recoveryHashes: [] });
    await app.get(SessionsService, { strict: false }).closeAll(user._id);
    await app.get(ThrottleService, { strict: false }).clear(ThrottleService.loginKey(email));
    console.log(`Mot de passe provisoire de ${user.email} : ${password}\nChangez-le dans « Mon compte » après la connexion.`);
  } finally {
    await app.close();
  }
}

run().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
