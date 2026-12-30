import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AiClientService, AiUnavailableError, AssistantIncident } from '../ai/ai-client.service';
import { AuthUser } from '../common/decorators';
import { IncidentStatus } from '../incidents/incident.enums';
import { Incident } from '../incidents/incident.schema';
import { SEVERITY_LABELS, STATUS_LABELS, TYPE_LABELS } from '../incidents/labels';
import { StatsOverview, StatsService } from '../incidents/stats/stats.service';
import { SitesService } from '../sites/sites.service';
import { MonthlyReport, MonthlyReportDocument } from './monthly-report.schema';

const VECTOR_INDEX = 'incident_embedding';
const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

export interface AskResponse {
  answer: string;
  sources: { id: string; reference: string; title: string; status: string }[];
  searched: number;
}

export interface MonthlyReportResponse {
  month: string;
  label: string;
  title: string;
  overview: string;
  highlights: string[];
  recommendations: string[];
  kpis: Record<string, unknown>;
  generatedAt: Date;
}

const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

/**
 * Assistant HSE : questions en langage courant sur les incidents (recherche sémantique Atlas Vector Search,
 * ou calcul local si l'index n'existe pas) et synthèse mensuelle rédigée par l'IA.
 */
@Injectable()
export class AssistantService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(AssistantService.name);
  private timer?: NodeJS.Timeout;
  private indexing = false;
  /** null = pas encore essayé ; false = Atlas Vector Search indisponible, calcul local. */
  private atlasVector: boolean | null = null;

  constructor(
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    @InjectModel(MonthlyReport.name) private readonly reports: Model<MonthlyReport>,
    private readonly ai: AiClientService,
    private readonly stats: StatsService,
    private readonly sites: SitesService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || !this.ai.enabled) return;
    const run = () => this.indexStale().catch((e) => this.log.warn(`Indexation : ${e.message}`));
    setTimeout(() => {
      void this.ensureVectorIndex();
      void run();
    }, 15_000).unref();
    this.timer = setInterval(run, 5 * 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Crée l'index Atlas Vector Search s'il manque (Atlas uniquement ; sans effet ailleurs). */
  async ensureVectorIndex(dimensions = 768): Promise<boolean> {
    try {
      const col = this.incidents.collection as any;
      const existing = await col.listSearchIndexes(VECTOR_INDEX).toArray();
      if (!existing.length) {
        await col.createSearchIndex({
          name: VECTOR_INDEX,
          type: 'vectorSearch',
          definition: { fields: [{ type: 'vector', path: 'embedding', numDimensions: dimensions, similarity: 'cosine' }, { type: 'filter', path: 'status' }] },
        });
        this.log.log(`Index ${VECTOR_INDEX} créé sur Atlas`);
      }
      return true;
    } catch (e) {
      this.log.warn(`Atlas Vector Search indisponible, recherche locale : ${(e as Error).message}`);
      this.atlasVector = false;
      return false;
    }
  }

  /** Texte indexé d'un incident. */
  private text(d: any): string {
    const transcripts = (d.media ?? []).map((m: any) => m.transcript?.text).filter(Boolean).join(' ');
    return [
      d.title, `${TYPE_LABELS[d.type as keyof typeof TYPE_LABELS] ?? d.type}, gravité ${SEVERITY_LABELS[d.severity as keyof typeof SEVERITY_LABELS] ?? d.severity}`,
      d.place, this.sites.zoneName(d.zoneId), this.sites.name(d.siteId ? String(d.siteId) : null), d.description, transcripts,
    ].filter(Boolean).join('. ').slice(0, 3000);
  }

  /** Calcule les vecteurs des incidents nouveaux ou modifiés (par lots). Retourne le nombre indexé. */
  async indexStale(max = 500): Promise<number> {
    if (this.indexing) return 0;
    this.indexing = true;
    let done = 0;
    try {
      while (done < max) {
        const batch = (await this.incidents.find({ embeddingStale: { $ne: false }, status: { $ne: IncidentStatus.Draft } }).limit(32).exec()) as any[];
        if (!batch.length) break;
        const { vectors } = await this.ai.embed(batch.map((d) => this.text(d)));
        for (const [k, d] of batch.entries()) {
          await this.incidents.updateOne({ _id: d._id }, { $set: { embedding: vectors[k], embeddingStale: false } }).exec();
        }
        done += batch.length;
      }
      if (done) this.log.log(`${done} incident(s) indexé(s) pour l'assistant`);
    } finally {
      this.indexing = false;
    }
    return done;
  }

  /** Incidents les plus proches d'une question. */
  async search(question: string, k = 8): Promise<any[]> {
    const [vector] = (await this.ai.embed([question])).vectors;
    if (this.atlasVector !== false) {
      try {
        const docs = await this.incidents.aggregate([
          { $vectorSearch: { index: VECTOR_INDEX, path: 'embedding', queryVector: vector, numCandidates: 100, limit: k, filter: { status: { $ne: IncidentStatus.Draft } } } },
          { $project: { embedding: 0 } },
        ]).exec();
        this.atlasVector = true;
        if (docs.length) return docs;
      } catch (e) {
        if (this.atlasVector === null) this.log.warn(`$vectorSearch indisponible, recherche locale : ${(e as Error).message}`);
        this.atlasVector = false;
      }
    }
    const all = (await this.incidents.find({ status: { $ne: IncidentStatus.Draft }, embeddingStale: false }).select('+embedding').exec()) as any[];
    return all
      .filter((d) => Array.isArray(d.embedding) && d.embedding.length)
      .map((d) => ({ d, s: cosine(vector, d.embedding) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, k)
      .map((x) => x.d);
  }

  private toContext(d: any): AssistantIncident {
    return {
      reference: d.reference, title: d.title ?? '', date: new Date(d.occurredAt).toISOString().slice(0, 10),
      site: this.sites.name(d.siteId ? String(d.siteId) : null) ?? '', type: TYPE_LABELS[d.type as keyof typeof TYPE_LABELS] ?? d.type,
      severity: SEVERITY_LABELS[d.severity as keyof typeof SEVERITY_LABELS] ?? d.severity,
      status: STATUS_LABELS[d.status as keyof typeof STATUS_LABELS] ?? d.status, text: (d.description ?? '').slice(0, 400),
    };
  }

  private statsText(s: StatsOverview): string {
    const k = s.kpis;
    const lines = [
      `Période : ${s.period.months} mois (du ${s.period.from.slice(0, 10)} au ${s.period.to.slice(0, 10)}).`,
      `Incidents : ${k.total} (ouverts ${k.open}, critiques ${k.critical}, clôturés ${k.closed}, à valider ${k.toValidate}).`,
      `Délai moyen de validation : ${k.avgValidationHours ?? '-'} h ; de clôture : ${k.avgCloseDays ?? '-'} j.`,
      `Actions correctives : ${k.actions.total} (en retard ${k.actions.late}, vérifiées ${k.actions.verified}).`,
      `Par mois : ${s.trend.map((t) => `${t.label} ${t.total}`).join(', ')}.`,
      `Par type : ${s.byType.map((t) => `${TYPE_LABELS[t.type]} ${t.count}`).join(', ')}.`,
      `Par site : ${s.bySite.map((t) => `${t.siteName ?? 'sans site'} ${t.total}`).join(', ')}.`,
    ];
    return lines.join('\n');
  }

  async ask(user: AuthUser, question: string): Promise<AskResponse> {
    const q = question?.trim();
    if (!q || q.length < 3) throw new BadRequestException('Posez une question (au moins 3 caractères)');
    try {
      await this.indexStale(200);
      const found = await this.search(q, 8);
      const stats = await this.stats.overview(user, { months: 12 });
      const r = await this.ai.ask({ question: q.slice(0, 500), incidents: found.map((d) => this.toContext(d)), stats: this.statsText(stats) });
      const byRef = new Map(found.map((d) => [d.reference, d]));
      return {
        answer: r.answer,
        sources: r.sources.filter((ref) => byRef.has(ref)).map((ref) => {
          const d = byRef.get(ref);
          return { id: String(d._id), reference: ref, title: d.title, status: d.status };
        }),
        searched: found.length,
      };
    } catch (e) {
      if (e instanceof AiUnavailableError) throw new ServiceUnavailableException(`Assistant indisponible : ${e.message}`);
      throw e;
    }
  }

  // ---------- synthèse mensuelle ----------

  private label(month: string) {
    const [y, m] = month.split('-').map(Number);
    return `${MONTHS_FR[m - 1]} ${y}`;
  }

  private toReport(d: MonthlyReportDocument): MonthlyReportResponse {
    return {
      month: d.month, label: this.label(d.month), title: d.title, overview: d.overview, highlights: d.highlights,
      recommendations: d.recommendations, kpis: d.kpis ?? {}, generatedAt: (d as any).updatedAt ?? (d as any).createdAt,
    };
  }

  async listMonthly(): Promise<MonthlyReportResponse[]> {
    return (await this.reports.find({}).sort({ month: -1 }).limit(24).exec()).map((d) => this.toReport(d));
  }

  async getMonthly(month: string): Promise<MonthlyReportResponse> {
    const d = await this.reports.findOne({ month }).exec();
    if (!d) throw new NotFoundException('Pas encore de synthèse pour ce mois');
    return this.toReport(d);
  }

  /** Rédige (ou réécrit) la synthèse d'un mois écoulé ou en cours. */
  async generateMonthly(user: AuthUser, month: string): Promise<MonthlyReportResponse> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '')) throw new BadRequestException('Mois attendu au format AAAA-MM');
    const stats = await this.stats.overview(user, { month });
    if (!stats.kpis.total) throw new BadRequestException(`Aucun incident en ${this.label(month)}`);
    const [y, m] = month.split('-').map(Number);
    const top = (await this.incidents
      .find({ status: { $ne: IncidentStatus.Draft }, occurredAt: { $gte: new Date(Date.UTC(y, m - 1, 1)), $lt: new Date(Date.UTC(y, m, 1)) } })
      .exec()) as any[];
    const order = { critical: 0, high: 1, medium: 2, low: 3 } as Record<string, number>;
    top.sort((a, b) => order[a.severity] - order[b.severity]);
    try {
      const s = await this.ai.monthlySummary({
        month: this.label(month),
        stats: { ...stats.kpis, parType: stats.byType, parSite: stats.bySite, parGravite: stats.bySeverity },
        incidents: top.slice(0, 15).map((d) => this.toContext(d)),
      });
      const doc = await this.reports.findOneAndUpdate(
        { month },
        { $set: { month, title: s.title, overview: s.overview, highlights: s.highlights, recommendations: s.recommendations, kpis: stats.kpis, generatedBy: new Types.ObjectId(user.id) } },
        { upsert: true, new: true },
      ).exec();
      return this.toReport(doc!);
    } catch (e) {
      if (e instanceof AiUnavailableError) throw new ServiceUnavailableException(`IA indisponible : ${e.message}`);
      throw e;
    }
  }
}
