import { Injectable } from '@nestjs/common';

/** Ce qui a pu changer. Les applications relisent alors ces données par l'API : aucun contenu ne passe ici, donc aucun droit à vérifier deux fois. */
export type LiveTopic = 'incidents' | 'actions' | 'inspections' | 'permits' | 'ppe' | 'handovers' | 'sites' | 'users' | 'emergencies' | 'notifications' | 'settings' | 'weather' | 'me';

export interface LiveClient {
  userId: string;
  send(topics: LiveTopic[]): void;
}

/** Attente avant d'écrire à un appareil : plusieurs changements du même instant ne font qu'un message. */
export const LIVE_GROUP_MS = 120;

/** Appareils connectés en direct. N'a besoin de rien d'autre : tous les services peuvent l'appeler. */
@Injectable()
export class LiveHub {
  private readonly clients = new Map<LiveClient, { topics: Set<LiveTopic>; timer: NodeJS.Timeout | null }>();

  add(client: LiveClient) {
    this.clients.set(client, { topics: new Set(), timer: null });
  }

  remove(client: LiveClient) {
    const c = this.clients.get(client);
    if (c?.timer) clearTimeout(c.timer);
    this.clients.delete(client);
  }

  get size() {
    return this.clients.size;
  }

  /** À tout le monde, ou seulement à ces personnes. */
  changed(topics: LiveTopic | LiveTopic[], userIds?: Iterable<string>) {
    const only = userIds ? new Set([...userIds].map(String)) : null;
    for (const [client, state] of this.clients) {
      if (only && !only.has(client.userId)) continue;
      for (const t of Array.isArray(topics) ? topics : [topics]) state.topics.add(t);
      state.timer ??= setTimeout(() => {
        const list = [...state.topics];
        state.topics.clear();
        state.timer = null;
        client.send(list);
      }, LIVE_GROUP_MS);
    }
  }
}
