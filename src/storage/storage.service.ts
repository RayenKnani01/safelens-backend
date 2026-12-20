import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createReadStream, ReadStream } from 'fs';
import { mkdir, rm, stat, writeFile } from 'fs/promises';
import { dirname, join, resolve, sep } from 'path';

/**
 * Stockage des fichiers (photos, audio). Pilote disque pour le développement ;
 * même interface pour MinIO/S3 plus tard.
 * Les clés sont générées par l'API (jamais par le client).
 */
@Injectable()
export class StorageService {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.get<string>('storageDir', 'uploads'));
  }

  private path(key: string): string {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error(`Clé de stockage invalide : ${key}`);
    return p;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }

  async read(key: string): Promise<{ stream: ReadStream; size: number }> {
    const p = this.path(key);
    try {
      const s = await stat(p);
      return { stream: createReadStream(p), size: s.size };
    } catch {
      throw new NotFoundException('Fichier introuvable');
    }
  }

  async readBuffer(key: string): Promise<Buffer> {
    const { readFile } = await import('fs/promises');
    return readFile(this.path(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}
