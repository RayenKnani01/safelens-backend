import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { base32Decode, base32Encode, currentStep, matchTotp, totpAt } from '../src/auth/totp';
import { seal, unseal } from '../src/auth/crypto';
import { Role } from '../src/common/role.enum';
import { MailService } from '../src/mail/mail.service';
import { templates } from '../src/mail/mail.templates';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASS = 'Secret@123';
const NEXT = 'Nouveau2026';

describe('comptes, codes et sessions', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeEach(async () => { t = await createTestApp(); app = t.app; });
  afterEach(() => app.close());

  const add = async (email: string, role = Role.Inspector, extra: Record<string, unknown> = {}) =>
    t.models.users.create({ fullName: email.split('@')[0], email, role, passwordHash: await UsersService.hash(PASS), ...extra } as any);
  /** Compte @test.tn : pas d'e-mail possible, donc pas de code. */
  const admin = async () => {
    await add('admin@test.tn', Role.Admin);
    return bearer((await http().post('/auth/login').send({ email: 'admin@test.tn', password: PASS }).expect(200)).body.accessToken);
  };
  const login = (email: string, body: Record<string, unknown> = {}) => http().post('/auth/login').send({ email, password: PASS, ...body });
  /** Connexion complète avec le code reçu par e-mail. */
  const signIn = async (email: string, device = 'Pixel 9') => {
    const c = (await login(email).expect(200)).body;
    return (await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: t.mail.code(email), deviceName: device, platform: 'mobile' }).expect(200)).body;
  };
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000');

  describe('nouvel appareil', () => {
    it('demande un code la première fois, puis reconnaît l’appareil', async () => {
      await add('rayen@mail.com');
      const c = (await login('Rayen@mail.com').expect(200)).body;
      expect(c).toMatchObject({ otpRequired: true, method: 'email', emailHint: 'ra•••@mail.com' });
      expect(c.accessToken).toBeUndefined();
      await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: wrong(t.mail.code('rayen@mail.com')) }).expect(400);
      const ok = (await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: t.mail.code('rayen@mail.com') }).expect(200)).body;
      await http().get('/auth/me').set(bearer(ok.accessToken)).expect(200).expect((r) => expect(r.body.emailVerified).toBe(true));
      // Même appareil : pas de code. Autre appareil, ou jeton d'un autre compte : code.
      expect((await login('rayen@mail.com', { deviceToken: ok.deviceToken }).expect(200)).body.accessToken).toBeTruthy();
      expect((await login('rayen@mail.com', { deviceToken: `${ok.deviceToken}x` })).body.otpRequired).toBe(true);
      await add('autre@mail.com');
      expect((await login('autre@mail.com', { deviceToken: ok.deviceToken })).body.otpRequired).toBe(true);
    });

    it('un code ne sert qu’une fois, expire, et tombe après 5 essais', async () => {
      await add('a@mail.com');
      const c = (await login('a@mail.com')).body;
      const code = t.mail.code('a@mail.com');
      await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code }).expect(200);
      await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code }).expect(400);

      const c2 = (await login('a@mail.com')).body;
      for (let i = 0; i < 5; i++) await http().post('/auth/login/verify').send({ challengeId: c2.challengeId, code: wrong(t.mail.code('a@mail.com')) }).expect(400);
      await http().post('/auth/login/verify').send({ challengeId: c2.challengeId, code: t.mail.code('a@mail.com') }).expect(400);

      const c3 = (await login('a@mail.com')).body;
      t.models.codes.docs.at(-1).expiresAt = new Date(Date.now() - 1);
      await http().post('/auth/login/verify').send({ challengeId: c3.challengeId, code: t.mail.code('a@mail.com') }).expect(400);
    });

    it('un nouveau code remplace l’ancien, avec un délai entre deux envois', async () => {
      await add('a@mail.com');
      const c = (await login('a@mail.com')).body;
      const old = t.mail.code('a@mail.com');
      await http().post('/auth/codes/resend').send({ challengeId: c.challengeId }).expect(429);
      t.models.codes.docs[0].sentAt = new Date(Date.now() - 60_000);
      await http().post('/auth/codes/resend').send({ challengeId: c.challengeId }).expect(200);
      const fresh = t.mail.code('a@mail.com');
      if (old !== fresh) await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: old }).expect(400);
      await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: fresh }).expect(200);
    });

    it('sans envoi d’e-mails, la connexion reste possible par mot de passe ; un envoi raté est signalé', async () => {
      await add('a@mail.com');
      t.mail.fail = true;
      expect((await login('a@mail.com').expect(502)).body.code).toBe('mail_failed');
      t.mail.mode = 'off';
      expect((await login('a@mail.com').expect(200)).body.accessToken).toBeTruthy();
      await http().post('/auth/password/forgot').send({ email: 'a@mail.com' }).expect(503);
      expect((await http().get('/auth/options').expect(200)).body).toEqual({ signup: false, reset: false, domains: [] });
    });

    it('ne garde ni code ni jeton en clair', async () => {
      await add('a@mail.com');
      const s = await signIn('a@mail.com');
      const code = t.mail.code('a@mail.com');
      const dump = JSON.stringify([t.models.codes.docs, t.models.devices.docs, t.models.sessions.docs, t.models.audit.docs]);
      expect(dump).not.toContain(`"${code}"`);
      expect(dump).not.toContain(s.deviceToken.split('.')[1]);
      expect(dump).not.toContain(PASS);
    });
  });

  describe('blocage', () => {
    it('bloque après 5 mauvais mots de passe, même avec le bon ensuite', async () => {
      await add('a@test.tn');
      for (let i = 0; i < 5; i++) await login('a@test.tn', { password: 'faux' }).expect(401);
      const r = await login('a@test.tn').expect(429);
      expect(r.body).toMatchObject({ code: 'locked' });
      expect(r.body.message).toContain('15 min');
      // Une adresse inconnue se comporte pareil : rien n'indique qu'elle n'existe pas.
      for (let i = 0; i < 5; i++) await login('inconnu@test.tn').expect(401);
      await login('inconnu@test.tn').expect(429);
    });

    it('des essais simultanés ne dépassent pas la limite', async () => {
      await add('a@test.tn');
      const all = await Promise.all(Array.from({ length: 12 }, () => login('a@test.tn', { password: 'faux' })));
      expect(all.filter((r) => r.status === 401)).toHaveLength(5);
      expect(all.filter((r) => r.status === 429)).toHaveLength(7);
    });

    it('un inconnu ne bloque pas le titulaire sur son appareil, et l’administrateur peut débloquer', async () => {
      const u = await add('a@mail.com');
      const s = await signIn('a@mail.com');
      for (let i = 0; i < 6; i++) await login('a@mail.com', { password: 'faux' });
      await login('a@mail.com').expect(429);
      await login('a@mail.com', { deviceToken: s.deviceToken }).expect(200);
      const h = await admin();
      const list = (await http().get('/users').set(h).expect(200)).body;
      expect(list.find((x: any) => x.email === 'a@mail.com').lockedUntil).toBeTruthy();
      expect(list.find((x: any) => x.email === 'admin@test.tn').lockedUntil).toBeNull();
      await http().post(`/users/${u._id}/unlock`).set(h).expect(200);
      await login('a@mail.com').expect(200);
    });

    it('une connexion réussie remet le compteur à zéro', async () => {
      await add('a@test.tn');
      for (let k = 0; k < 3; k++) {
        for (let i = 0; i < 4; i++) await login('a@test.tn', { password: 'faux' }).expect(401);
        await login('a@test.tn').expect(200);
      }
    });
  });

  describe('inscription', () => {
    const FORM = { fullName: 'Sami Ben Ali', email: 'sami@etap.com.tn', password: PASS, role: 'supervisor', note: 'Équipe El Borma' };
    const register = async (body = {}) => (await http().post('/auth/register').send({ ...FORM, ...body }).expect(202)).body;
    const verified = async () => {
      const c = await register();
      await http().post('/auth/register/verify').send({ challengeId: c.challengeId, code: t.mail.code(FORM.email) }).expect(200, { status: 'pending' });
      return t.models.users.docs.find((u) => u.email === FORM.email);
    };

    it('prévient la boîte qui envoie si aucun administrateur n’a de vraie adresse', async () => {
      const c = await register();
      await http().post('/auth/register/verify').send({ challengeId: c.challengeId, code: t.mail.code(FORM.email) }).expect(200);
      expect(t.mail.last('boite@gmail.com').text).toContain(FORM.email);

      const cfg = (user: string) => ({ getOrThrow: () => ({ host: 'h', port: 465, user, pass: user && 'x', from: '', exemptDomains: ['safelens.tn'], console: true }) }) as any;
      expect(new MailService(cfg('moi@gmail.com')).reachable(['admin@safelens.tn'])).toEqual(['moi@gmail.com']);
      expect(new MailService(cfg('moi@gmail.com')).reachable(['admin@safelens.tn', 'chef@mail.com'])).toEqual(['chef@mail.com']);
      expect(new MailService(cfg('')).reachable(['admin@safelens.tn'])).toEqual([]);
    });

    it('vérifie l’adresse, prévient l’administrateur, puis ouvre le compte après validation', async () => {
      const h = await admin();
      await add('chef@mail.com', Role.Admin);
      const c = await register();
      // Rien n'existe tant que l'adresse n'est pas prouvée.
      expect(t.models.users.docs.some((u) => u.email === FORM.email)).toBe(false);
      await http().post('/auth/register/verify').send({ challengeId: c.challengeId, code: t.mail.code(FORM.email) }).expect(200);
      const bell = (await http().get('/notifications').set(h).expect(200)).body;
      expect(bell.items[0]).toMatchObject({ kind: 'account_requested', body: 'Sami Ben Ali · sami@etap.com.tn' });
      expect(t.mail.last('chef@mail.com').text).toContain('Équipe El Borma');

      expect((await login(FORM.email).expect(403)).body.code).toBe('pending');
      const list = (await http().get('/users').set(h)).body;
      const u = list.find((x: any) => x.email === FORM.email);
      expect(u).toMatchObject({ status: 'pending', isActive: false, role: 'supervisor', requestNote: 'Équipe El Borma', emailVerified: true });
      // Une demande n'est pas un compte : ni activation directe, ni action corrective.
      await http().patch(`/users/${u.id}`).set(h).send({ isActive: true }).expect(400);
      expect((await http().get('/users/assignees').set(h)).body.some((x: any) => x.id === u.id)).toBe(false);

      const sites = (await http().get('/sites').set(h)).body;
      const ok = await http().post(`/users/${u.id}/approve`).set(h).send({ role: 'inspector', siteIds: [sites[0].id] }).expect(200);
      expect(ok.body).toMatchObject({ status: 'active', isActive: true, role: 'inspector', siteIds: [sites[0].id] });
      expect(t.mail.last(FORM.email).subject).toContain('validé');
      await http().post(`/users/${u.id}/approve`).set(h).send({ role: 'admin' }).expect(400);
      expect((await signIn(FORM.email)).accessToken).toBeTruthy();
    });

    it('un refus est expliqué, et la personne peut redemander', async () => {
      const h = await admin();
      const u = await verified();
      await http().post(`/users/${u._id}/reject`).set(h).send({ reason: 'Prestataire' }).expect(200);
      expect(t.mail.last(FORM.email).text).toContain('Prestataire');
      expect((await login(FORM.email).expect(403)).body.code).toBe('rejected');
      await verified();
      expect(t.models.users.docs.filter((x) => x.email === FORM.email)).toHaveLength(1);
    });

    it('ne révèle pas qu’une adresse a déjà un compte', async () => {
      await add(FORM.email, Role.Inspector);
      const c = await register();
      expect(Object.keys(c).sort()).toEqual(['challengeId', 'emailHint', 'expiresIn']);
      expect(t.mail.last(FORM.email).subject).toContain('déjà un compte');
      for (const code of ['000000', '123456']) await http().post('/auth/register/verify').send({ challengeId: c.challengeId, code }).expect(400);
      expect(t.models.users.docs).toHaveLength(1);
      await login(FORM.email).expect(200);
    });

    it('la demande d’un autre ne peut pas voler l’adresse', async () => {
      const victim = await register();
      const code = t.mail.code(FORM.email);
      await register({ password: 'Attaquant9' });
      await http().post('/auth/register/verify').send({ challengeId: victim.challengeId, code }).expect(200);
      const u = t.models.users.docs.find((x) => x.email === FORM.email);
      expect(await UsersService.verify(PASS, u.passwordHash)).toBe(true);
    });

    it('refuse le rôle administrateur, un mot de passe faible et un domaine non autorisé', async () => {
      const h = await admin();
      await http().post('/auth/register').send({ ...FORM, role: 'admin' }).expect(400);
      for (const password of ['court1', 'sanschiffre', '1234567890']) await http().post('/auth/register').send({ ...FORM, password }).expect(400);
      await http().patch('/settings').set(h).send({ allowedEmailDomains: ['pas un domaine'] }).expect(400);
      await http().patch('/settings').set(h).send({ allowedEmailDomains: ['@ETAP.com.tn'] }).expect(200);
      expect((await http().get('/auth/options')).body.domains).toEqual(['etap.com.tn']);
      expect((await http().post('/auth/register').send({ ...FORM, email: 'x@gmail.com' }).expect(400)).body.code).toBe('domain');
      await register();
      await http().patch('/settings').set(h).send({ signupEnabled: false }).expect(200);
      expect((await http().post('/auth/register').send(FORM).expect(403)).body.code).toBe('signup_off');
    });

    it('limite les demandes venant du même réseau', async () => {
      let last = 0;
      for (let i = 0; i < 101; i++) last = (await http().post('/auth/password/forgot').send({ email: `p${i}@mail.com` })).status;
      expect(last).toBe(429);
    });
  });

  describe('mot de passe oublié', () => {
    it('change le mot de passe, ferme les sessions et lève le blocage', async () => {
      await add('a@mail.com');
      const s = await signIn('a@mail.com');
      for (let i = 0; i < 6; i++) await login('a@mail.com', { password: 'faux' });
      const c = (await http().post('/auth/password/forgot').send({ email: 'a@mail.com' }).expect(202)).body;
      await http().post('/auth/password/reset').send({ challengeId: c.challengeId, code: t.mail.code('a@mail.com'), password: 'faible' }).expect(400);
      await http().post('/auth/password/reset').send({ challengeId: c.challengeId, code: t.mail.code('a@mail.com'), password: NEXT }).expect(204);
      expect(t.mail.last('a@mail.com').subject).toContain('mot de passe a changé');
      await http().get('/auth/me').set(bearer(s.accessToken)).expect(401);
      // L'ancien appareil n'est plus de confiance.
      expect((await login('a@mail.com', { password: NEXT, deviceToken: s.deviceToken }).expect(200)).body.otpRequired).toBe(true);
      await login('a@mail.com').expect(401);
    });

    it('répond pareil pour une adresse inconnue ou un compte désactivé', async () => {
      await add('off@mail.com', Role.Inspector, { isActive: false });
      for (const email of ['personne@mail.com', 'off@mail.com']) {
        const c = (await http().post('/auth/password/forgot').send({ email }).expect(202)).body;
        expect(Object.keys(c).sort()).toEqual(['challengeId', 'emailHint', 'expiresIn']);
        await http().post('/auth/codes/resend').send({ challengeId: c.challengeId }).expect(429);
        await http().post('/auth/password/reset').send({ challengeId: c.challengeId, code: '123456', password: NEXT }).expect(400);
      }
      expect(t.mail.sent).toHaveLength(0);
    });

    it('un code de connexion ne permet pas de changer le mot de passe', async () => {
      await add('a@mail.com');
      const c = (await login('a@mail.com')).body;
      await http().post('/auth/password/reset').send({ challengeId: c.challengeId, code: t.mail.code('a@mail.com'), password: NEXT }).expect(400);
    });
  });

  describe('invitation', () => {
    const INVITE = { fullName: 'Leïla Trabelsi', email: 'leila@mail.com', role: 'inspector' };

    it('la personne choisit son mot de passe avec le code reçu', async () => {
      const h = await admin();
      const r = (await http().post('/users/invite').set(h).send(INVITE).expect(201)).body;
      expect(r).toMatchObject({ sent: true, code: null, user: { status: 'invited', isActive: false } });
      expect(t.mail.last(INVITE.email).text).toContain('/invitation#leila%40mail.com');
      await login(INVITE.email).expect(401);
      const code = t.mail.code(INVITE.email);
      await http().post('/auth/invitation/accept').send({ email: INVITE.email, code: wrong(code), password: NEXT }).expect(400);
      await http().post('/auth/invitation/accept').send({ email: INVITE.email, code, password: NEXT }).expect(200, { email: INVITE.email, role: 'inspector' });
      await http().post('/auth/invitation/accept').send({ email: INVITE.email, code, password: 'Encore1234' }).expect(400);
      expect((await login(INVITE.email, { password: NEXT }).expect(200)).body.otpRequired).toBe(true);
      await http().post('/users/invite').set(h).send(INVITE).expect(409);
    });

    it('sans e-mail possible, le code revient à l’administrateur ; un nouvel envoi annule l’ancien', async () => {
      const h = await admin();
      const a = (await http().post('/users/invite').set(h).send({ ...INVITE, email: 'leila@test.tn' }).expect(201)).body;
      expect(a).toMatchObject({ sent: false });
      const b = (await http().post(`/users/${a.user.id}/invite`).set(h).expect(200)).body;
      if (a.code !== b.code) await http().post('/auth/invitation/accept').send({ email: 'leila@test.tn', code: a.code, password: NEXT }).expect(400);
      await http().post('/auth/invitation/accept').send({ email: 'leila@test.tn', code: b.code, password: NEXT }).expect(200);
      expect(t.models.users.docs.at(-1).emailVerifiedAt).toBeNull();
      await http().post(`/users/${a.user.id}/invite`).set(h).expect(400);
    });

    it('une invitation s’annule et disparaît tout à fait', async () => {
      const h = await admin();
      const a = (await http().post('/users/invite').set(h).send(INVITE)).body;
      const code = t.mail.code(INVITE.email);
      await http().delete(`/users/${a.user.id}`).set(h).expect(204);
      await http().post('/auth/invitation/accept').send({ email: INVITE.email, code, password: NEXT }).expect(400);
      expect(t.models.users.docs.some((u) => u.email === INVITE.email)).toBe(false);
    });
  });

  describe('application d’authentification', () => {
    const enable = async (email: string) => {
      const s = await signIn(email);
      const h = bearer(s.accessToken);
      await http().post('/auth/me/totp/setup').set(h).send({ password: 'faux' }).expect(400);
      const { secret, otpauthUrl, qr } = (await http().post('/auth/me/totp/setup').set(h).send({ password: PASS }).expect(200)).body;
      expect(otpauthUrl).toContain(`secret=${secret}`);
      expect(qr).toMatch(/^data:image\/png;base64,/);
      await http().post('/auth/me/totp/enable').set(h).send({ code: wrong(totpAt(secret, currentStep())) }).expect(400);
      const step = currentStep();
      const { recoveryCodes } = (await http().post('/auth/me/totp/enable').set(h).send({ code: totpAt(secret, step) }).expect(200)).body;
      return { secret, recoveryCodes, step, h, session: s };
    };

    it('remplace l’e-mail sur un nouvel appareil ; un code ne passe pas deux fois', async () => {
      await add('a@mail.com');
      const { secret, step, recoveryCodes } = await enable('a@mail.com');
      expect(recoveryCodes).toHaveLength(8);
      const c = (await login('a@mail.com').expect(200)).body;
      expect(c).toMatchObject({ otpRequired: true, method: 'totp', emailHint: null });
      await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: totpAt(secret, step) }).expect(400);
      await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: totpAt(secret, step + 1) }).expect(200);
      expect(JSON.stringify(t.models.users.docs)).not.toContain(secret);
    });

    it('un code de secours marche une seule fois', async () => {
      await add('a@mail.com');
      const { recoveryCodes } = await enable('a@mail.com');
      const c1 = (await login('a@mail.com')).body;
      await http().post('/auth/login/verify').send({ challengeId: c1.challengeId, code: recoveryCodes[0].toLowerCase() }).expect(200);
      const c2 = (await login('a@mail.com')).body;
      await http().post('/auth/login/verify').send({ challengeId: c2.challengeId, code: recoveryCodes[0] }).expect(400);
      await http().post('/auth/login/verify').send({ challengeId: c2.challengeId, code: recoveryCodes[1] }).expect(200);
    });

    it('se désactive avec le mot de passe, ou par l’administrateur si le téléphone est perdu', async () => {
      const u = await add('a@mail.com');
      const { h } = await enable('a@mail.com');
      await http().post('/auth/me/totp/disable').set(h).send({ password: 'faux' }).expect(400);
      await http().post('/auth/me/totp/disable').set(h).send({ password: PASS }).expect(204);
      expect((await login('a@mail.com')).body.method).toBe('email');
      u.totpEnabledAt = new Date();
      const a = await admin();
      await http().post(`/users/${u._id}/reset-totp`).set(a).expect(204);
      await http().get('/auth/me').set(h).expect(401);
      await http().post(`/users/${u._id}/reset-totp`).set(a).expect(400);
    });

    it('suit la norme RFC 6238', () => {
      const secret = base32Encode(Buffer.from('12345678901234567890'));
      expect(base32Decode(secret).toString()).toBe('12345678901234567890');
      for (const [time, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [2000000000, '279037']] as const) {
        expect(totpAt(secret, currentStep(time * 1000))).toBe(code);
        expect(matchTotp(secret, code, time * 1000 + 30_000)).toBe(currentStep(time * 1000));
        expect(matchTotp(secret, code, time * 1000 + 90_000)).toBeNull();
      }
      const box = seal('clé', 'SECRET');
      expect(unseal('clé', box)).toBe('SECRET');
      expect(unseal('autre', box)).toBeNull();
    });
  });

  describe('mon compte et mes appareils', () => {
    it('liste les connexions et déconnecte un autre appareil tout de suite', async () => {
      await add('a@mail.com');
      const phone = await signIn('a@mail.com', 'Pixel 9');
      const pc = await signIn('a@mail.com', 'Bureau');
      const list = (await http().get('/auth/me/sessions').set(bearer(pc.accessToken)).expect(200)).body;
      expect(list.map((s: any) => [s.deviceName, s.current]).sort()).toEqual([['Bureau', true], ['Pixel 9', false]]);
      const other = list.find((s: any) => !s.current);
      await http().delete(`/auth/me/sessions/${other.id}`).set(bearer(pc.accessToken)).expect(204);
      await http().get('/auth/me').set(bearer(phone.accessToken)).expect(401);
      expect((await login('a@mail.com', { deviceToken: phone.deviceToken })).body.otpRequired).toBe(true);
      // La session d'un autre compte n'est pas accessible.
      await add('b@mail.com');
      const b = await signIn('b@mail.com');
      await http().delete(`/auth/me/sessions/${list.find((s: any) => s.current).id}`).set(bearer(b.accessToken)).expect(404);
    });

    it('se déconnecter ferme le jeton mais garde l’appareil de confiance', async () => {
      await add('a@mail.com');
      const s = await signIn('a@mail.com');
      await http().post('/auth/logout').set(bearer(s.accessToken)).expect(204);
      await http().get('/auth/me').set(bearer(s.accessToken)).expect(401);
      expect((await login('a@mail.com', { deviceToken: s.deviceToken })).body.accessToken).toBeTruthy();
    });

    it('changer de mot de passe garde cet appareil et déconnecte les autres', async () => {
      await add('a@mail.com');
      const phone = await signIn('a@mail.com');
      const pc = await signIn('a@mail.com');
      const send = (body: object) => http().post('/auth/me/password').set(bearer(pc.accessToken)).send(body);
      await send({ currentPassword: 'faux', newPassword: NEXT }).expect(400);
      await send({ currentPassword: PASS, newPassword: PASS }).expect(400);
      await send({ currentPassword: PASS, newPassword: NEXT }).expect(204);
      await http().get('/auth/me').set(bearer(pc.accessToken)).expect(200);
      await http().get('/auth/me').set(bearer(phone.accessToken)).expect(401);
      expect((await login('a@mail.com', { password: NEXT, deviceToken: pc.deviceToken })).body.accessToken).toBeTruthy();
    });

    it('modifie le nom, et l’adresse seulement après un code envoyé à la nouvelle', async () => {
      const h = await admin();
      await http().patch('/auth/me').set(h).send({ fullName: '  Rayen Knani ', language: 'ar' }).expect(200).expect((r) => expect(r.body).toMatchObject({ fullName: 'Rayen Knani', language: 'ar' }));
      await http().patch('/auth/me').set(h).send({ role: 'admin' }).expect(400);
      const c = (await http().post('/auth/me/email').set(h).send({ email: 'rayen@mail.com', password: PASS }).expect(202)).body;
      expect(t.mail.last('rayen@mail.com').html).toContain('dir="rtl"');
      expect((await http().get('/auth/me').set(h)).body.email).toBe('admin@test.tn');
      await http().post('/auth/me/email/verify').set(h).send({ challengeId: c.challengeId, code: t.mail.code('rayen@mail.com') }).expect(200).expect((r) => expect(r.body.email).toBe('rayen@mail.com'));
      await add('pris@mail.com');
      await http().post('/auth/me/email').set(h).send({ email: 'pris@mail.com', password: PASS }).expect(409);
    });

    it('le code d’une autre personne ne change pas mon adresse', async () => {
      const h = await admin();
      const c = (await http().post('/auth/me/email').set(h).send({ email: 'x@mail.com', password: PASS }).expect(202)).body;
      await add('b@test.tn');
      const b = bearer((await login('b@test.tn')).body.accessToken);
      await http().post('/auth/me/email/verify').set(b).send({ challengeId: c.challengeId, code: t.mail.code('x@mail.com') }).expect(400);
    });
  });

  describe('administration', () => {
    it('garde toujours un administrateur, et déconnecte à distance', async () => {
      const h = await admin();
      const me = (await http().get('/auth/me').set(h)).body;
      await http().patch(`/users/${me.id}`).set(h).send({ isActive: false }).expect(400);
      await http().patch(`/users/${me.id}`).set(h).send({ role: 'viewer' }).expect(400);
      await add('admin2@test.tn', Role.Admin);
      const u = await add('a@test.tn');
      const s = bearer((await login('a@test.tn')).body.accessToken);
      await http().post(`/users/${u._id}/logout`).set(h).expect(204);
      await http().get('/auth/me').set(s).expect(401);
      const s2 = bearer((await login('a@test.tn')).body.accessToken);
      await http().patch(`/users/${u._id}`).set(h).send({ isActive: false }).expect(200);
      await http().get('/auth/me').set(s2).expect(401);
      await http().patch(`/users/${me.id}`).set(h).send({ role: 'viewer' }).expect(200);
    });

    it('modifie le nom, l’adresse, la langue et le rôle d’une autre personne', async () => {
      const h = await admin();
      const u = await add('sami@mail.com');
      const phone = await signIn('sami@mail.com');
      const reset = (await http().post('/auth/password/forgot').send({ email: 'sami@mail.com' }).expect(202)).body;
      const code = t.mail.code('sami@mail.com');
      const r = (await http().patch(`/users/${u._id}`).set(h).send({ fullName: '  Sami Trabelsi ', email: 'Sami.T@Mail.com', role: 'supervisor', language: 'ar' }).expect(200)).body;
      expect(r).toMatchObject({ fullName: 'Sami Trabelsi', email: 'sami.t@mail.com', role: 'supervisor', language: 'ar', emailVerified: false });
      // Les deux adresses sont prévenues, et un code envoyé à l'ancienne ne sert plus.
      expect(t.mail.last('sami@mail.com').subject).toContain('بريدك');
      expect(t.mail.last('sami.t@mail.com').text).toContain('sami.t@mail.com');
      await http().post('/auth/password/reset').send({ challengeId: reset.challengeId, code, password: NEXT }).expect(400);
      // Il reste connecté sur son téléphone, puis se connecte avec la nouvelle adresse et le même mot de passe.
      await http().get('/auth/me').set(bearer(phone.accessToken)).expect(200).expect((x) => expect(x.body.email).toBe('sami.t@mail.com'));
      await login('sami@mail.com').expect(401);
      const s = await signIn('sami.t@mail.com');
      await http().get('/auth/me').set(bearer(s.accessToken)).expect((x) => expect(x.body.emailVerified).toBe(true));
    });

    it('refuse une adresse prise ou invalide, et sa propre adresse sans code', async () => {
      const h = await admin();
      const u = await add('a@mail.com');
      await add('b@mail.com');
      await http().patch(`/users/${u._id}`).set(h).send({ email: 'B@mail.com' }).expect(409);
      await http().patch(`/users/${u._id}`).set(h).send({ email: 'pas une adresse' }).expect(400);
      await http().patch(`/users/${u._id}`).set(h).send({ fullName: 'A' }).expect(400);
      expect(u.email).toBe('a@mail.com');
      const me = (await http().get('/auth/me').set(h)).body;
      await http().patch(`/users/${me.id}`).set(h).send({ email: 'autre@mail.com' }).expect(400);
      await http().patch(`/users/${me.id}`).set(h).send({ email: 'admin@test.tn', fullName: 'Admin Deux' }).expect(200);
      const i = (await http().post('/users/invite').set(h).send({ fullName: 'Leila', email: 'leila@mail.com', role: 'inspector' })).body;
      await http().patch(`/users/${i.user.id}`).set(h).send({ email: 'leila2@mail.com' }).expect(400);
    });

    it('supprime un compte : plus d’accès, l’adresse est libre, le nom reste dans l’historique', async () => {
      const h = await admin();
      const u = await add('sami@mail.com', Role.Inspector, { fullName: 'Sami Trabelsi' });
      const s = await signIn('sami@mail.com');
      const inc = (await http().post('/incidents').set(bearer(s.accessToken)).send({ title: 'Fuite sur la pompe', type: 'leak', severity: 'high', submit: true })).body;
      await t.models.phoneAlerts.create({ userId: u._id, topic: 'canal', enabled: true } as any);
      await t.models.notifications.create({ userId: u._id, kind: 'action_assigned', title: 'x' } as any);
      expect((await http().get(`/users/${u._id}/departure`).set(h).expect(200)).body).toMatchObject({ reports: 1, actions: 0, inspections: 0, schedules: 0, permits: [], ppe: 0 });
      await http().delete(`/users/${u._id}`).set(h).expect(204);

      await http().get('/auth/me').set(bearer(s.accessToken)).expect(401);
      await login('sami@mail.com').expect(401);
      expect((await http().get('/users').set(h)).body.map((x: any) => x.email)).toEqual(['admin@test.tn']);
      const raw = JSON.stringify(t.models.users.docs.find((d) => String(d._id) === String(u._id)));
      expect(raw).not.toContain('sami@mail.com');
      for (const m of ['phoneAlerts', 'notifications', 'sessions', 'devices'] as const) expect(t.models[m].docs.filter((d: any) => String(d.userId) === String(u._id))).toHaveLength(0);
      // Le rapport dit toujours qui l'a envoyé.
      expect((await http().get(`/incidents/${inc.id}`).set(h).expect(200)).body.reporter.fullName).toBe('Sami Trabelsi');
      // Deux fois : le compte n'existe plus. L'adresse, elle, peut resservir.
      await http().delete(`/users/${u._id}`).set(h).expect(404);
      await http().patch(`/users/${u._id}`).set(h).send({ fullName: 'Retour' }).expect(404);
      await http().post('/users/invite').set(h).send({ fullName: 'Sami', email: 'sami@mail.com', role: 'inspector' }).expect(201);
    });

    it('le travail en cours passe à quelqu’un d’autre avant la suppression', async () => {
      const h = await admin();
      const [site, other] = [await t.models.sites.create({ name: 'Champ d’El Borma', code: 'EBM' } as any), await t.models.sites.create({ name: 'Champ de Sabria', code: 'SBR' } as any)];
      const u = await add('sami@test.tn', Role.Inspector, { fullName: 'Sami', siteIds: [site._id] });
      const near = await add('zied@test.tn', Role.Inspector, { fullName: 'Zied', siteIds: [site._id] });
      const far = await add('amel@test.tn', Role.Supervisor, { fullName: 'Amel', siteIds: [other._id] });
      const boss = await add('dir@test.tn', Role.Viewer);
      const inc = await t.models.incidents.create({ title: 'x', siteId: site._id, reporterId: near._id } as any);
      const open = await t.models.actions.create({ title: 'Poser un bac', incidentId: inc._id, assigneeId: u._id, createdBy: far._id, status: 'open', dueDate: new Date() } as any);
      const done = await t.models.actions.create({ title: 'Déjà fait', incidentId: inc._id, assigneeId: u._id, createdBy: far._id, status: 'verified', dueDate: new Date() } as any);
      const visit = await t.models.inspections.create({ title: 'Ronde', siteId: site._id, assigneeId: u._id, createdBy: far._id, status: 'planned', dueDate: new Date() } as any);
      const every = await t.models.schedules.create({ siteId: site._id, assigneeId: u._id, createdBy: far._id, frequency: 'weekly', active: true } as any);

      const d = (await http().get(`/users/${u._id}/departure`).set(h).expect(200)).body;
      expect(d).toMatchObject({ actions: 1, inspections: 1, schedules: 1 });
      expect(d.successors.map((x: any) => [x.fullName, x.sameSites])).toEqual([['Zied', true], ['Amel', false]]);
      await http().delete(`/users/${u._id}`).set(h).expect(409);
      await http().delete(`/users/${u._id}`).set(h).send({ successorId: String(boss._id) }).expect(409); // la direction ne fait pas d'inspection
      await http().delete(`/users/${u._id}`).set(h).send({ successorId: String(u._id) }).expect(409);
      expect(u.status).toBe('active');

      await http().delete(`/users/${u._id}`).set(h).send({ successorId: String(near._id) }).expect(204);
      for (const x of [open, visit, every]) expect(String(x.assigneeId)).toBe(String(near._id));
      expect(open.history.at(-1)).toMatchObject({ event: 'reassigned', comment: 'Compte de Sami supprimé' });
      expect(String(done.assigneeId)).toBe(String(u._id)); // ce qu'il a fait reste à son nom
      const sent = t.models.notifications.docs.filter((n) => String(n.userId) === String(near._id));
      expect(sent.map((n) => n.title)).toEqual(['Action à réaliser : Poser un bac', '1 inspection et 1 récurrence vous sont confiées']);
    });

    it('un permis en cours bloque la suppression', async () => {
      const h = await admin();
      const u = await add('sami@test.tn');
      const p = await t.models.permits.create({ reference: 'PT-2026-0007', title: 'Soudure', holderId: u._id, requesterId: u._id, status: 'active', startedAt: new Date() } as any);
      expect((await http().get(`/users/${u._id}/departure`).set(h)).body.permits).toEqual([{ id: String(p._id), reference: 'PT-2026-0007', title: 'Soudure' }]);
      const r = await http().delete(`/users/${u._id}`).set(h).expect(409);
      expect(r.body.message).toContain('PT-2026-0007');
      p.status = 'closed';
      await http().delete(`/users/${u._id}`).set(h).expect(204);
    });

    it('ne se supprime pas soi-même, et garde un administrateur', async () => {
      const h = await admin();
      const me = (await http().get('/auth/me').set(h)).body;
      const second = await add('admin2@test.tn', Role.Admin);
      await http().delete(`/users/${me.id}`).set(h).expect(400);
      await http().delete(`/users/${second._id}`).set(h).expect(204);
      await http().delete('/users/nimporte').set(h).expect(404);
    });

    it('réserve la gestion des comptes à ceux qui en gèrent, et les réglages à l’administrateur', async () => {
      const u = await add('a@test.tn', Role.HseManager);
      const h = bearer((await login('a@test.tn')).body.accessToken);
      await add('i@test.tn');
      const inspector = bearer((await login('i@test.tn')).body.accessToken);
      for (const path of ['invite', `${u._id}/approve`, `${u._id}/reject`, `${u._id}/unlock`, `${u._id}/logout`, `${u._id}/reset-totp`]) {
        await http().post(`/users/${path}`).set(inspector).send({}).expect(403);
        // Sur son propre compte ou un compte de son rang, un responsable HSE ne peut rien.
        if (path !== 'invite') await http().post(`/users/${path}`).set(h).send(path.endsWith('approve') ? { role: 'inspector' } : {}).expect(403);
      }
      await http().get('/users').set(inspector).expect(403);
      await http().get('/users/rights').set(inspector).expect(403);
      await http().delete(`/users/${u._id}`).set(h).expect(403);
      await http().patch(`/users/${u._id}`).set(h).send({ role: 'admin' }).expect(403);
      await http().get(`/users/${u._id}/departure`).set(h).expect(403);
      await http().post('/users').set(h).send({ fullName: 'X Y', email: 'x@test.tn', password: PASS }).expect(403);
      await http().post('/settings/test-mail').set(h).send({ to: 'x@mail.com' }).expect(403);
    });

    it('trace les actions de compte sans secret', async () => {
      const h = await admin();
      await add('a@mail.com');
      await signIn('a@mail.com');
      await login('a@mail.com', { password: 'faux' });
      await http().post('/users/invite').set(h).send({ fullName: 'Zied', email: 'z@mail.com', role: 'inspector' });
      await new Promise((r) => setTimeout(r, 20));
      const actions = t.models.audit.docs.map((d) => d.action);
      expect(actions).toEqual(expect.arrayContaining(['auth.code_sent', 'auth.login', 'auth.login_failed', 'user.invite']));
      await http().post('/settings/test-mail').set(h).send({ to: 'x@mail.com' }).expect(204);
      expect(t.mail.last('x@mail.com').subject).toContain('Test');
    });

    it('échappe un nom piégé dans les e-mails', () => {
      const m = templates.request('<img src=x onerror=alert(1)>\r\nBcc: tous@mail.com', 'x@mail.com', '<b>', 'http://localhost');
      expect(m.html).not.toContain('<img src=x');
      expect(m.subject).not.toMatch(/[\r\n]/);
    });
  });
});
