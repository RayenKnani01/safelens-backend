import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { correctSiteName, distanceKm, siteShortName, SitesService } from '../src/sites/sites.service';
import { TUNISIA_SITES } from '../src/sites/tunisia-sites';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

describe('Sites', () => {
  let app: INestApplication;
  let token: string;
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    ({ app } = await createTestApp());
    await app.get(UsersService).create({ fullName: 'Insp', email: 'i@t.tn', password: 'Secret@123', role: Role.Inspector });
    token = (await http().post('/auth/login').send({ email: 'i@t.tn', password: 'Secret@123' })).body.accessToken;
  });
  afterEach(() => app.close());

  it('seeds the Tunisian oil and gas sites at startup, with coordinates inside Tunisia', async () => {
    await http().get('/sites').expect(401);
    const r = await http().get('/sites').set('Authorization', `Bearer ${token}`).expect(200);
    expect(r.body).toHaveLength(TUNISIA_SITES.length);
    for (const s of r.body) {
      expect(s.lat).toBeGreaterThan(30); expect(s.lat).toBeLessThan(38);
      expect(s.lng).toBeGreaterThan(7.5); expect(s.lng).toBeLessThan(12.5);
    }
    expect(r.body.map((s: any) => s.code)).toEqual(expect.arrayContaining(['EBM', 'MSK', 'HSD', 'NWR', 'ASH']));
  });

  it('sorts by distance from the inspector and validates the position', async () => {
    const sfax = { lat: 34.74, lng: 10.76 };
    const r = await http().get(`/sites?lat=${sfax.lat}&lng=${sfax.lng}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(r.body[0].code).toBe('SEI'); // Sidi El Itayem, ~25 km de Sfax
    const d = r.body.map((s: any) => s.distanceKm);
    expect([...d].sort((a, b) => a - b)).toEqual(d);
    await http().get('/sites?lat=abc&lng=10').set('Authorization', `Bearer ${token}`).expect(400);
  });

  it('links an incident to a site and returns its name; refuses an unknown site', async () => {
    const sites = (await http().get('/sites').set('Authorization', `Bearer ${token}`)).body;
    const miskar = sites.find((s: any) => s.code === 'MSK');
    const r = await http().post('/incidents').set('Authorization', `Bearer ${token}`).send({ title: 'Fuite plateforme', siteId: miskar.id }).expect(201);
    expect(r.body).toMatchObject({ siteId: miskar.id, siteName: 'Champ de Miskar (offshore)' });
    await http().post('/incidents').set('Authorization', `Bearer ${token}`).send({ title: 'X site', siteId: '6760f1a2b3c4d5e6f7a8b9c0' }).expect(400);
  });

  it('computes great-circle distances', () => {
    expect(Math.round(distanceKm({ lat: 36.8065, lng: 10.1815 }, { lat: 34.7406, lng: 10.7603 }))).toBe(236); // Tunis–Sfax
  });

  it('summarises visible incidents per site for the dashboard map', async () => {
    const sites = (await http().get('/sites').set('Authorization', `Bearer ${token}`)).body;
    const msk = sites.find((s: any) => s.code === 'MSK').id;
    const ebm = sites.find((s: any) => s.code === 'EBM').id;
    const auth = { Authorization: `Bearer ${token}` };
    await http().post('/incidents').set(auth).send({ title: 'Fuite A', siteId: msk, severity: 'critical', submit: true }).expect(201);
    await http().post('/incidents').set(auth).send({ title: 'Fuite B', siteId: msk, severity: 'low', submit: true }).expect(201);
    await http().post('/incidents').set(auth).send({ title: 'Brouillon', siteId: ebm }).expect(201); // brouillon : ignoré
    await http().post('/incidents').set(auth).send({ title: 'Sans site', submit: true }).expect(201);
    const r = await http().get('/incidents/stats/by-site').set(auth).expect(200);
    expect(r.body[0]).toEqual({ siteId: msk, siteName: 'Champ de Miskar (offshore)', total: 2, open: 2, toValidate: 2, criticalOpen: 1, maxOpenSeverity: 'critical' });
    expect(r.body.find((s: any) => s.siteId === null)).toMatchObject({ total: 1 });
    expect(r.body.find((s: any) => s.siteId === ebm)).toBeUndefined();
  });
  it('recognises a site in a note even when the transcription misspells it', async () => {
    const svc = app.get(SitesService);
    const code = async (t: string) => (await svc.matchText(t))?.code ?? null;
    expect(await code('fuite de gaz au derrick 2 à El Borma')).toBe('EBM');
    expect(await code('fuite au champ d el borna, près du bac')).toBe('EBM');
    expect(await code('fumée sur la plateforme Achtart')).toBe('ASH');
    expect(await code('incendie à Ash tart')).toBe('ASH');
    expect(await code('déversement à miskhar')).toBe('MSK');
    expect(await code('fuite au terminal de la skira')).toBe('SKH');
    expect(await code('تسريب في البرمة')).toBe('EBM');
    expect(await code('casque manquant, inspecteur ETAP, zone de stockage')).toBeNull();
    expect(await code('fuite près de la pompe principale')).toBeNull();
  });
  it('writes the recognised site correctly everywhere', () => {
    expect(TUNISIA_SITES.map((s) => siteShortName(s.name))).toEqual([
      'El Borma', 'Nawara', 'Chouech Es Saida', 'Sabria', 'Ezzaouia', 'Sidi El Itayem', 'Ashtart', 'Miskar',
      'Hasdrubal', 'La Skhira', 'Gabès', 'Bizerte', 'Siège ETAP',
    ]);
    expect(correctSiteName('derrick 2 au champ d el borna', 'Champ d’El Borma')).toBe('derrick 2 au champ d’El Borma');
    expect(correctSiteName('Fuite de gaz au derrick 2 - El Borma', 'Champ d’El Borma')).toBe('Fuite de gaz au derrick 2 - El Borma');
    expect(correctSiteName('Fumée noire sur la plateforme Achtart près du séparateur', 'Champ d’Ashtart (offshore)'))
      .toBe('Fumée noire sur la plateforme Ashtart près du séparateur');
    expect(correctSiteName('incendie à Ash tart', 'Champ d’Ashtart (offshore)')).toBe('incendie à Ashtart');
    expect(correctSiteName('fuite au terminal de la skira', 'Terminal de La Skhira')).toBe('fuite au terminal de La Skhira');
    expect(correctSiteName('fuite à sidi el itayam', 'Champ de Sidi El Itayem')).toBe('fuite à Sidi El Itayem');
    expect(correctSiteName('casque manquant zone nord', 'Champ d’El Borma')).toBe('casque manquant zone nord');
  });
});
