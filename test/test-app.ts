import { OfflineModule } from '../src/offline/offline.module';
import { Site } from '../src/sites/site.schema';
import { SiteBoardController } from '../src/site-board/site-board.controller';
import { SiteBoardService } from '../src/site-board/site-board.service';
import { SitesController } from '../src/sites/sites.controller';
import { SitesService } from '../src/sites/sites.service';
import { AppSettings } from '../src/settings/app-settings.schema';
import { SettingsController } from '../src/settings/settings.controller';
import { SettingsService } from '../src/settings/settings.service';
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
import { ProfilePhotosService } from '../src/users/profile-photos.service';
import { UserRightsService } from '../src/users/user-rights.service';
import { UsersService } from '../src/users/users.service';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MediaController } from '../src/incidents/media/media.controller';
import { MediaService } from '../src/incidents/media/media.service';
import { StorageService } from '../src/storage/storage.service';
import { TranscriptionResult, TranscriptionService } from '../src/transcription/transcription.service';
import { AiDraftController, AutoEvacuationController } from '../src/incidents/ai/ai-draft.controller';
import { AutoEvacuationService } from '../src/incidents/ai/auto-evacuation.service';
import { AiDraftService } from '../src/incidents/ai/ai-draft.service';
import { AiClientService, AiUnavailableError, ReportProposal } from '../src/ai/ai-client.service';
import { FakeModel } from './fake-model';
import { CorrectiveAction } from '../src/incidents/actions/action.schema';
import { ActionsController } from '../src/incidents/actions/actions.controller';
import { ActionsService } from '../src/incidents/actions/actions.service';
import { IncidentPdfService } from '../src/incidents/pdf/incident-pdf.service';
import { IncidentsExportService } from '../src/incidents/stats/incidents-export.service';
import { StatsService } from '../src/incidents/stats/stats.service';
import { Notification } from '../src/notifications/notification.schema';
import { NotificationsController } from '../src/notifications/notifications.controller';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PhoneAlert } from '../src/notifications/phone-alert.schema';
import { PhoneAlertsService } from '../src/notifications/phone-alerts.service';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AssistantController } from '../src/assistant/assistant.controller';
import { AssistantService } from '../src/assistant/assistant.service';
import { MonthlyReport } from '../src/assistant/monthly-report.schema';
import { AuditController } from '../src/audit/audit.controller';
import { AuditInterceptor } from '../src/audit/audit.interceptor';
import { AuditEntry } from '../src/audit/audit.schema';
import { AuditService } from '../src/audit/audit.service';
import { Handover } from '../src/handovers/handover.schema';
import { HandoversController } from '../src/handovers/handovers.controller';
import { HandoversService } from '../src/handovers/handovers.service';
import { ChecklistTemplate, Inspection, InspectionSchedule } from '../src/inspections/inspection.schema';
import { InspectionsController } from '../src/inspections/inspections.controller';
import { InspectionsService } from '../src/inspections/inspections.service';
import { EmergenciesController } from '../src/emergencies/emergencies.controller';
import { EmergenciesService } from '../src/emergencies/emergencies.service';
import { Emergency } from '../src/emergencies/emergency.schema';
import { Permit } from '../src/permits/permit.schema';
import { PermitPdfService } from '../src/permits/permit-pdf.service';
import { PermitsController } from '../src/permits/permits.controller';
import { PermitsService } from '../src/permits/permits.service';
import { PpeExportService } from '../src/ppe/ppe-export.service';
import { PpeController } from '../src/ppe/ppe.controller';
import { PpeIssue, PpeStock, PpeUnit } from '../src/ppe/ppe.schema';
import { PpeService } from '../src/ppe/ppe.service';
import { DeparturesController } from '../src/departures/departures.controller';
import { DeparturesService } from '../src/departures/departures.service';
import { AccessService } from '../src/auth/access.service';
import { LiveGateway } from '../src/live/live.gateway';
import { LiveModule } from '../src/live/live.module';
import { AccountsController } from '../src/auth/accounts.controller';
import { AccountsService } from '../src/auth/accounts.service';
import { AuthCode } from '../src/auth/auth-code.schema';
import { CodesService } from '../src/auth/codes.service';
import { Session, TrustedDevice } from '../src/auth/session.schema';
import { SessionsService } from '../src/auth/sessions.service';
import { MailService } from '../src/mail/mail.service';
import { Mail } from '../src/mail/mail.templates';
import { Throttle } from '../src/security/throttle.schema';
import { ThrottleService } from '../src/security/throttle.service';
import { OpenMeteoClient, Point } from '../src/weather/open-meteo.client';
import { WeatherAlertsService } from '../src/weather/weather-alerts.service';
import { WeatherController } from '../src/weather/weather.controller';
import { dayOf, Reading } from '../src/weather/weather.rules';
import { PastDay, WeatherHistory, WeatherNotice } from '../src/weather/weather.schema';
import { WeatherService } from '../src/weather/weather.service';
import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';

/** Faux serveur d'e-mails : garde les messages. @test.tn et @safelens.tn n'en reçoivent pas, comme les comptes de démo. */
export class FakeMail {
  mode: 'smtp' | 'console' | 'off' = 'smtp';
  fail = false;
  sent: { to: string; mail: Mail }[] = [];
  canDeliver(email: string) { return this.mode !== 'off' && !/@(t|test|safelens)\.tn$/.test(email); }
  reachable(emails: string[]) { const real = emails.filter((e) => this.canDeliver(e)); return real.length ? real : ['boite@gmail.com']; }
  assertReady() { if (this.mode === 'off') throw new ServiceUnavailableException({ statusCode: 503, code: 'mail_off', message: 'off' }); }
  async send(to: string, mail: Mail) {
    if (!this.canDeliver(to)) return;
    if (this.fail) throw new BadGatewayException({ statusCode: 502, code: 'mail_failed', message: 'échec' });
    this.sent.push({ to, mail });
  }
  post(to: string, mail: Mail) { void this.send(to, mail).catch(() => undefined); }
  /** Dernier code à 6 chiffres reçu par cette adresse. */
  code(to: string) { return this.last(to).text.match(/^\d{6}$/m)?.[0] ?? ''; }
  last(to: string) { return this.sent.filter((m) => m.to === to).at(-1)!.mail; }
}

/**
 * Fausse météo : une journée tiède et calme, que chaque test change heure par heure avec `hour`.
 * Éteinte par défaut, pour que les autres tests ne s'en occupent pas.
 */
export class FakeWeather {
  enabled = false;
  fail = false;
  calls = 0;
  pastCalls: { points: Point[]; from: string; to: string }[] = [];
  /** Change une heure : (point, date, heure à Tunis, jour « AAAA-MM-JJ »). */
  hour: (p: Point, at: Date, hour: number, day: string) => Partial<Reading> = () => ({});
  maxOf: (p: Point, day: string) => number | null = () => 25;

  private range(points: Point[], from: string, days: number): Reading[][] {
    if (this.fail) throw new Error('Open-Meteo a répondu 503');
    const start = Date.parse(`${from}T00:00:00+01:00`);
    return points.map((p) => Array.from({ length: days * 24 }, (_, i) => {
      const at = new Date(start + i * 3_600_000), h = i % 24;
      return { at, temp: 24, humidity: 30, wind: 10, gust: 18, cloud: 50, day: h >= 6 && h < 19, dust: 20, ...this.hour(p, at, h, dayOf(at)) };
    }));
  }
  async forecast(points: Point[]) { this.calls++; return this.range(points, dayOf(new Date()), 5); }
  async past(points: Point[], from: string, to: string) {
    this.pastCalls.push({ points, from, to });
    return this.range(points, from, (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1);
  }
  async pastDays(points: Point[], from: string, to: string): Promise<PastDay[][]> {
    if (this.fail) throw new Error('Open-Meteo a répondu 503');
    const n = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    return points.map((p) => Array.from({ length: n }, (_, i) => {
      const d = new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10);
      return { d, t: this.maxOf(p, d), g: 30 };
    }));
  }
}

/** Faux service IA : détections et rapport scénarisés. */
export class FakeAi {
  enabled = true;
  detectorReady = true;
  llmReady = true;
  detections = [{ label: 'no_helmet', confidence: 0.82, box: [0.1, 0.1, 0.2, 0.2] }];
  proposal: ReportProposal = {
    title: 'Ouvrier sans casque près du derrick',
    description: 'Un ouvrier travaille sans casque à proximité du derrick pendant une manœuvre.',
    type: 'ppe', probability: 3, consequence: 4,
    hazards: ['Chute d’objets sur la tête'], actions: ['Faire porter le casque immédiatement'], questions: [],
  };
  reportCalls: any[] = [];
  async detect() {
    if (!this.detectorReady) throw new AiUnavailableError('Modèle de détection absent');
    return { detections: this.detections, hazards: [] };
  }
  embedCalls = 0;
  /** Vecteur jouet : présence de quelques mots-clés, pour tester la recherche. */
  async embed(texts: string[]) {
    this.embedCalls++;
    if (!this.llmReady) throw new AiUnavailableError('Ollama injoignable');
    const words = ['fuite', 'casque', 'feu', 'huile', 'gilet', 'ashtart', 'borma'];
    return { model: 'fake', vectors: texts.map((t) => [...words.map((w): number => (t.toLowerCase().includes(w) ? 1 : 0)), 0.01]) };
  }
  askCalls: any[] = [];
  async ask(input: any) {
    this.askCalls.push(input);
    if (!this.llmReady) throw new AiUnavailableError('Ollama injoignable');
    return { answer: `${input.incidents.length} incident(s) trouvé(s).`, sources: input.incidents.slice(0, 2).map((i: any) => i.reference).concat(['INC-1999-0001']) };
  }
  async monthlySummary(input: any) {
    return { title: `Synthèse ${input.month}`, overview: `${input.stats.total} incidents.`, highlights: ['Un fait marquant'], recommendations: ['Une recommandation'] };
  }
  async handover(input: any) {
    return { summary: `Résumé : ${input.transcript.slice(0, 20)}`, in_progress: ['Vanne V-12'], risks: ['Sol glissant'], to_do: [] };
  }
  async report(input: any) {
    this.reportCalls.push(input);
    if (!this.llmReady) throw new AiUnavailableError('Ollama injoignable');
    return { proposal: { ...this.proposal }, model: 'qwen2.5:3b' };
  }
}

/** Faux service Whisper : renvoie un texte fixe, ou échoue. */
export class FakeTranscriber {
  enabled = true;
  calls = 0;
  languages: (string | null)[] = [];
  fail = false;
  text = 'Fuite d’huile sur la pompe, zone B.';
  async transcribe(_a?: Buffer, _f?: string, _m?: string, language: string | null = null): Promise<TranscriptionResult> {
    this.calls++;
    this.languages.push(language);
    await new Promise((r) => setTimeout(r, 5));
    if (this.fail) throw new Error('service indisponible');
    return { text: this.text, language: 'fr', duration: 3.2 };
  }
}

/** Application complète avec des modèles en mémoire (aucune base MongoDB). */
export async function createTestApp(opts: { storageDir?: string } = {}) {
  process.env.STORAGE_DIR = opts.storageDir ?? mkdtempSync(join(tmpdir(), 'safelens-test-'));
  const transcriber = new FakeTranscriber();
  const ai = new FakeAi();
  const mail = new FakeMail();
  const weather = new FakeWeather();
  const models = {
    users: new FakeModel<User>(() => ({
      isActive: true, language: 'fr', siteId: null, siteIds: [], status: 'active', emailVerifiedAt: null, requestNote: '', lastLoginAt: null,
      totpSecret: '', totpEnabledAt: null, totpLastStep: 0, recoveryHashes: [], photoKey: '',
    }) as unknown as Partial<User>),
    codes: new FakeModel<AuthCode>(),
    sessions: new FakeModel<Session>(),
    devices: new FakeModel<TrustedDevice>(),
    throttles: new FakeModel<Throttle>(),
    settings: new FakeModel<AppSettings>(),
    incidents: new FakeModel<Incident>(() => ({ history: [], media: [], aiDraft: { status: 'none' }, location: null, siteId: null, clientUuid: null, weather: null, weatherTries: 0 }) as unknown as Partial<Incident>),
    counters: new FakeModel<Counter>(),
    sites: new FakeModel<Site>(() => ({ active: true, approximate: true, closedAt: null, closedReason: '', seedKey: null, zones: [], plan: null, markers: [] }) as unknown as Partial<Site>),
    actions: new FakeModel<CorrectiveAction>(() => ({ history: [], proof: null, completedAt: null, verifiedAt: null, overdueNotifiedAt: null, escalatedAt: null }) as unknown as Partial<CorrectiveAction>),
    phoneAlerts: new FakeModel<PhoneAlert>({ enabled: true } as Partial<PhoneAlert>),
    notifications: new FakeModel<Notification>({ readAt: null } as Partial<Notification>),
    checklists: new FakeModel<ChecklistTemplate>({ active: true } as Partial<ChecklistTemplate>),
    inspections: new FakeModel<Inspection>(() => ({
      answers: [], incidentIds: [], note: '', completedAt: null, photos: [], spontaneous: false, scheduleId: null, reminderSentAt: null, escalatedAt: null,
    }) as unknown as Partial<Inspection>),
    schedules: new FakeModel<InspectionSchedule>({ active: true, lastDueDate: null, weekday: 1, dayOfMonth: 1 } as Partial<InspectionSchedule>),
    handovers: new FakeModel<Handover>(() => ({ acknowledgedBy: [], inProgress: [], risks: [], toDo: [], transcript: '', summary: '', error: '' }) as unknown as Partial<Handover>),
    emergencies: new FakeModel<Emergency>(() => ({ closedAt: null, closedBy: null, outcome: '', comment: '' }) as unknown as Partial<Emergency>),
    permits: new FakeModel<Permit>(() => ({ supervisorId: null, hseId: null, startedAt: null, suspendedAt: null, closedAt: null, remindedAt: null }) as unknown as Partial<Permit>),
    ppeStock: new FakeModel<PpeStock>(() => ({ quantity: 0, min: 0, size: '', moves: [] }) as unknown as Partial<PpeStock>),
    ppeUnits: new FakeModel<PpeUnit>(() => ({ out: false, issueId: null, reminded: 0, checks: [] }) as unknown as Partial<PpeUnit>),
    ppeIssues: new FakeModel<PpeIssue>(() => ({
      size: '', quantity: 1, reason: 'new', note: '', holderId: null, unitId: null, serial: '', requestedAt: null, givenAt: null, givenBy: null, receivedAt: null,
      replaceAt: null, endedAt: null, endComment: '', replacesId: null, remindedAt: null, clientUuid: null,
    }) as unknown as Partial<PpeIssue>),
    weatherNotices: new FakeModel<WeatherNotice>(() => ({ permitId: null, people: 0, test: false }) as unknown as Partial<WeatherNotice>),
    weatherHistories: new FakeModel<WeatherHistory>(() => ({ days: [] }) as unknown as Partial<WeatherHistory>),
    reports: new FakeModel<MonthlyReport>(),
    audit: new FakeModel<AuditEntry>(),
  };
  const ref = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [config], ignoreEnvFile: true }),
      JwtModule.register({ secret: 'test-secret', signOptions: { expiresIn: '1h' } }),
      OfflineModule,
      LiveModule,
    ],
    controllers: [HealthController, AuthController, AccountsController, DeparturesController, UsersController, IncidentsController, MediaController, AiDraftController, AutoEvacuationController, SitesController, SiteBoardController, ActionsController, NotificationsController, InspectionsController, HandoversController, EmergenciesController, PermitsController, PpeController, WeatherController, AssistantController, AuditController, SettingsController],
    providers: [
      UsersService,
      ProfilePhotosService,
      UserRightsService,
      AuthService,
      AccountsService,
      DeparturesService,
      CodesService,
      SessionsService,
      AccessService,
      LiveGateway,
      ThrottleService,
      { provide: MailService, useValue: mail },
      { provide: getModelToken(AuthCode.name), useValue: models.codes },
      { provide: getModelToken(Session.name), useValue: models.sessions },
      { provide: getModelToken(TrustedDevice.name), useValue: models.devices },
      { provide: getModelToken(Throttle.name), useValue: models.throttles },
      IncidentsService,
      MediaService,
      StorageService,
      { provide: TranscriptionService, useValue: transcriber },
      AiDraftService,
      AutoEvacuationService,
      { provide: AiClientService, useValue: ai },
      { provide: getModelToken(User.name), useValue: models.users },
      { provide: getModelToken(Incident.name), useValue: models.incidents },
      { provide: getModelToken(Counter.name), useValue: models.counters },
      { provide: getModelToken(Site.name), useValue: models.sites },
      SitesService,
      SiteBoardService,
      SettingsService,
      { provide: getModelToken(AppSettings.name), useValue: models.settings },
      ActionsService,
      IncidentPdfService,
      StatsService,
      IncidentsExportService,
      NotificationsService,
      PhoneAlertsService,
      { provide: getModelToken(PhoneAlert.name), useValue: models.phoneAlerts },
      { provide: getModelToken(CorrectiveAction.name), useValue: models.actions },
      { provide: getModelToken(Notification.name), useValue: models.notifications },
      InspectionsService,
      HandoversService,
      EmergenciesService,
      { provide: getModelToken(Emergency.name), useValue: models.emergencies },
      PermitsService,
      PermitPdfService,
      { provide: getModelToken(Permit.name), useValue: models.permits },
      PpeService,
      PpeExportService,
      { provide: getModelToken(PpeStock.name), useValue: models.ppeStock },
      { provide: getModelToken(PpeUnit.name), useValue: models.ppeUnits },
      { provide: getModelToken(PpeIssue.name), useValue: models.ppeIssues },
      { provide: OpenMeteoClient, useValue: weather },
      WeatherService,
      WeatherAlertsService,
      { provide: getModelToken(WeatherNotice.name), useValue: models.weatherNotices },
      { provide: getModelToken(WeatherHistory.name), useValue: models.weatherHistories },
      AssistantService,
      AuditService,
      { provide: getModelToken(ChecklistTemplate.name), useValue: models.checklists },
      { provide: getModelToken(Inspection.name), useValue: models.inspections },
      { provide: getModelToken(InspectionSchedule.name), useValue: models.schedules },
      { provide: getModelToken(Handover.name), useValue: models.handovers },
      { provide: getModelToken(MonthlyReport.name), useValue: models.reports },
      { provide: getModelToken(AuditEntry.name), useValue: models.audit },
      { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  }).compile();
  const app: INestApplication = ref.createNestApplication();
  setupApp(app, ['http://localhost:5173']);
  await app.init();
  return { app, models, transcriber, ai, mail, weather, storageDir: process.env.STORAGE_DIR! };
}
