import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface Detection {
  label: string;
  confidence: number;
  box: number[];
}

export interface ReportProposal {
  title: string;
  description: string;
  type: string;
  probability: number;
  consequence: number;
  hazards: string[];
  actions: string[];
  questions: string[];
  risk_justification?: string;
  /** Lieu cité dans la note, vide sinon. */
  place?: string;
  /** Champs que la note ne permet pas de remplir (type, place, severity, description). */
  missing?: string[];
}

/** Le service IA répond « pas disponible » (modèle non entraîné, Ollama arrêté…). */
export class AiUnavailableError extends Error {}

/** Incident tel que le service IA le lit (questions, synthèse). */
export interface AssistantIncident {
  reference: string;
  title: string;
  date: string;
  site: string;
  type: string;
  severity: string;
  status: string;
  text: string;
}

export interface MonthlySummary {
  title: string;
  overview: string;
  highlights: string[];
  recommendations: string[];
}

export interface HandoverSummary {
  summary: string;
  in_progress: string[];
  risks: string[];
  to_do: string[];
}

/** Client du service IA Python : détection d'images et rapport LLM. */
@Injectable()
export class AiClientService {
  private readonly baseUrl: string;

  constructor(config: ConfigService) {
    this.baseUrl = (config.get<string>('aiServiceUrl') ?? '').replace(/\/$/, '');
  }

  get enabled(): boolean {
    return this.baseUrl.length > 0;
  }

  async detect(image: Buffer, filename: string, mimeType: string): Promise<{ detections: Detection[]; hazards: string[] }> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(image)], { type: mimeType }), filename);
    const body = await this.call('/detect', { method: 'POST', body: form }, 60_000);
    return { detections: body.detections ?? [], hazards: body.hazards ?? [] };
  }

  async report(input: {
    transcript: string;
    detections: { label: string; confidence: number }[];
    title?: string;
    place?: string;
    type_hint?: string;
    language?: string;
  }): Promise<{ proposal: ReportProposal; model: string }> {
    const body = await this.call(
      '/report',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) },
      240_000,
    );
    return { proposal: body.proposal, model: body.model };
  }

  /** Vecteurs pour la recherche sémantique (un par texte). */
  async embed(texts: string[]): Promise<{ model: string; vectors: number[][] }> {
    const body = await this.post('/embed', { texts }, 120_000);
    return { model: body.model, vectors: body.vectors };
  }

  async ask(input: { question: string; incidents: AssistantIncident[]; stats: string }): Promise<{ answer: string; sources: string[] }> {
    return this.post('/ask', input, 240_000);
  }

  async monthlySummary(input: { month: string; stats: unknown; incidents: AssistantIncident[] }): Promise<MonthlySummary> {
    return this.post('/summary', input, 240_000);
  }

  async handover(input: { transcript: string; site: string }): Promise<HandoverSummary> {
    return this.post('/handover', input, 240_000);
  }

  private post(path: string, json: unknown, timeoutMs: number) {
    return this.call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) }, timeoutMs);
  }

  private async call(path: string, init: RequestInit, timeoutMs: number): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new AiUnavailableError(`Service IA injoignable : ${(e as Error).message}`);
    }
    const text = await res.text();
    const detail = (() => { try { return JSON.parse(text).detail ?? text; } catch { return text; } })();
    if (res.status === 503) throw new AiUnavailableError(String(detail).slice(0, 300));
    if (!res.ok) throw new Error(`Service IA ${path} : HTTP ${res.status} ${String(detail).slice(0, 300)}`);
    return JSON.parse(text);
  }
}
