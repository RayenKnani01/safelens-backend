import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

export interface VoiceFile {
  name: string;
  size: number;
  sha256: string;
}
interface VoicePack {
  id: string;
  languages: string[];
  files: VoiceFile[];
}

/**
 * Modèles de parole que le téléphone garde pour comprendre une note vocale sans réseau.
 * Ils pèsent plus de 100 Mo : ils ne sont ni dans l'application ni dans le dépôt.
 * `npm run voice:get` les télécharge une fois sur le serveur, les téléphones les prennent ici en Wi-Fi.
 */
@Injectable()
export class OfflineService {
  private readonly dir: string;
  private readonly packs: VoicePack[];

  constructor(config: ConfigService) {
    this.dir = resolve(config.get<string>('voiceDir', 'voice-models'));
    this.packs = JSON.parse(readFileSync(resolve('voice-packs.json'), 'utf8')) as VoicePack[];
  }

  /** Modèles présents en entier sur le serveur. */
  voice() {
    return {
      packs: this.packs
        .filter((p) => p.files.every((f) => this.complete(p.id, f)))
        .map((p) => ({
          id: p.id,
          languages: p.languages,
          size: p.files.reduce((n, f) => n + f.size, 0),
          files: p.files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
        })),
    };
  }

  /** Chemin d'un fichier de la liste ; tout autre nom est refusé, donc aucun autre fichier du serveur n'est lisible. */
  file(id: string, name: string): string {
    const f = this.packs.find((p) => p.id === id)?.files.find((x) => x.name === name);
    if (!f || !this.complete(id, f)) throw new NotFoundException('Fichier introuvable');
    return join(this.dir, id, f.name);
  }

  private complete(id: string, f: VoiceFile): boolean {
    try {
      return statSync(join(this.dir, id, f.name)).size === f.size;
    } catch {
      return false;
    }
  }
}
