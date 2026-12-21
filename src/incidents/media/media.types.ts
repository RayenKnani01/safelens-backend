/** Langues de note vocale proposées à l'inspecteur. */
export const SPOKEN_LANGUAGES = ['fr', 'ar', 'en'] as const;

export enum MediaKind {
  Photo = 'photo',
  Audio = 'audio',
}

export enum TranscriptStatus {
  None = 'none',               // photo
  Pending = 'pending',
  Done = 'done',
  Failed = 'failed',
  Unavailable = 'unavailable', // service IA non configuré
}

export const MEDIA_RULES: Record<MediaKind, { mimes: string[]; maxBytes: number; maxCount: number; ext: Record<string, string> }> = {
  [MediaKind.Photo]: {
    mimes: ['image/jpeg', 'image/png', 'image/webp'],
    maxBytes: 10 * 1024 * 1024,
    maxCount: 6,
    ext: { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' },
  },
  [MediaKind.Audio]: {
    mimes: ['audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave',
      'audio/ogg', 'audio/webm', 'audio/3gpp', 'audio/amr'],
    maxBytes: 20 * 1024 * 1024,
    maxCount: 3,
    ext: {
      'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3',
      'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
      'audio/3gpp': '3gp', 'audio/amr': 'amr',
    },
  },
};

/** Taille max acceptée par la route (la plus grande des deux). */
export const MAX_UPLOAD_BYTES = Math.max(...Object.values(MEDIA_RULES).map((r) => r.maxBytes));

/** Vérifie la signature binaire des images (le type annoncé par le client ne suffit pas). */
/** Type réel d'une image d'après ses premiers octets (JPEG, PNG, WebP), sinon null. */
export function sniffImage(buf: Buffer): string | null {
  for (const mime of ['image/jpeg', 'image/png', 'image/webp']) if (looksLikeImage(buf, mime)) return mime;
  return null;
}

export function looksLikeImage(buf: Buffer, mime: string): boolean {
  if (mime === 'image/jpeg') return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === 'image/png') return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/webp') return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}

/** Normalise quelques types envoyés par les téléphones. */
export function normalizeMime(mime: string, filename: string): string {
  const m = (mime || '').toLowerCase().split(';')[0].trim();
  if (m && m !== 'application/octet-stream') return m;
  const ext = filename.toLowerCase().split('.').pop();
  const byExt: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    m4a: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', webm: 'audio/webm', '3gp': 'audio/3gpp',
  };
  return byExt[ext ?? ''] ?? m;
}
