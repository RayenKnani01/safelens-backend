import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { IncomingMessage, Server } from 'http';
import { Duplex } from 'stream';
import { RawData, WebSocket, WebSocketServer } from 'ws';
import { AccessService } from '../auth/access.service';
import { LiveClient, LiveHub } from './live.hub';

export const LIVE_PATH = '/live';
/** Temps laissé pour présenter son jeton. */
const HELLO_MS = 5_000;
/** Ping : une connexion morte se voit, et les box Internet ne coupent pas une ligne silencieuse. */
const PING_MS = 25_000;
/** Compte désactivé ou session fermée à distance : la ligne se coupe au plus tard ce délai après. */
const RECHECK_MS = 60_000;
const MAX_PER_USER = 10;
/** Codes de fermeture : 4401, se reconnecter ; 4429, trop d'appareils. */
export const DENIED = 4401, TOO_MANY = 4429;

/**
 * Liaison en direct (WebSocket). Le premier message porte le jeton, jamais l'adresse : une adresse finit dans les journaux.
 * Le serveur dit seulement quoi relire ; les données passent toujours par l'API, avec ses droits.
 */
@Injectable()
export class LiveGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(LiveGateway.name);
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
  private server: Server | null = null;
  private readonly perUser = new Map<string, number>();

  constructor(private readonly host: HttpAdapterHost, private readonly access: AccessService, private readonly hub: LiveHub) {}

  onApplicationBootstrap() {
    this.server = this.host.httpAdapter?.getHttpServer?.() ?? null; // absent dans les scripts (npm run seed)
    this.server?.on('upgrade', this.upgrade);
  }

  onApplicationShutdown() {
    this.server?.off('upgrade', this.upgrade);
    for (const s of this.sockets.clients) s.terminate();
    this.sockets.close();
  }

  private readonly upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((req.url ?? '').split('?')[0] !== LIVE_PATH) return socket.destroy();
    this.sockets.handleUpgrade(req, socket, head, (ws) => this.greet(ws));
  };

  private greet(ws: WebSocket) {
    const late = setTimeout(() => ws.close(DENIED, 'jeton attendu'), HELLO_MS);
    ws.on('error', () => ws.terminate());
    ws.once('close', () => clearTimeout(late));
    ws.once('message', (raw: RawData) => {
      clearTimeout(late);
      void this.open(ws, tokenOf(raw)).catch((e) => {
        this.log.warn(`Liaison en direct : ${(e as Error).message}`);
        ws.close(1011);
      });
    });
  }

  private async open(ws: WebSocket, token: string) {
    const who = token ? await this.access.identify(token) : null;
    if (!who) return ws.close(DENIED, 'session expirée');
    if (ws.readyState !== WebSocket.OPEN) return;
    const id = who.user.id, open = this.perUser.get(id) ?? 0;
    if (open >= MAX_PER_USER) return ws.close(TOO_MANY, 'trop d’appareils');
    this.perUser.set(id, open + 1);
    const client: LiveClient = { userId: id, send: (topics) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ changed: topics })) };
    this.hub.add(client);

    let alive = true;
    ws.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, PING_MS);
    const check = setInterval(() => void this.access.identify(token).then((ok) => ok ?? ws.close(DENIED, 'session expirée'), () => undefined), RECHECK_MS);
    ws.on('close', () => {
      clearInterval(ping);
      clearInterval(check);
      this.hub.remove(client);
      const left = (this.perUser.get(id) ?? 1) - 1;
      left > 0 ? this.perUser.set(id, left) : this.perUser.delete(id);
    });
    ws.send(JSON.stringify({ ready: true }));
  }
}

function tokenOf(raw: RawData): string {
  try {
    const t = (JSON.parse(String(raw)) as { token?: unknown })?.token;
    return typeof t === 'string' ? t : '';
  } catch {
    return '';
  }
}
