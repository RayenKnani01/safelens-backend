import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface TranscriptionResult {
  text: string;
  language: string | null;
  duration: number | null;
}

/** Client du service IA Python (Whisper). Désactivé si AI_SERVICE_URL est vide. */
@Injectable()
export class TranscriptionService {
  private readonly log = new Logger(TranscriptionService.name);
  private readonly baseUrl: string;

  constructor(config: ConfigService) {
    this.baseUrl = (config.get<string>('aiServiceUrl') ?? '').replace(/\/$/, '');
  }

  get enabled(): boolean {
    return this.baseUrl.length > 0;
  }

  /** [language] : fr, ar ou en choisi par l'inspecteur ; null = détection automatique. */
  async transcribe(audio: Buffer, filename: string, mimeType: string, language: string | null = null): Promise<TranscriptionResult> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: mimeType }), filename);
    if (language) form.append('language', language);
    const res = await fetch(`${this.baseUrl}/transcribe`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Service IA : HTTP ${res.status} ${detail.slice(0, 200)}`);
    }
    const body = (await res.json()) as Partial<TranscriptionResult>;
    this.log.log(`Transcription ${filename} : ${body.language ?? '?'}, ${String(body.text ?? '').length} caractères`);
    return { text: String(body.text ?? '').trim(), language: body.language ?? null, duration: body.duration ?? null };
  }
}
