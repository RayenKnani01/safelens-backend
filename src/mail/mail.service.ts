import { BadGatewayException, Injectable, Logger, OnApplicationBootstrap, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';
import { Mail } from './mail.templates';

export interface MailConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  exemptDomains: string[];
  /** Développement sans SMTP : les e-mails s'affichent dans la fenêtre du serveur. */
  console: boolean;
}

export type MailMode = 'smtp' | 'console' | 'off';

/** Envoi des e-mails par SMTP (Gmail avec un mot de passe d'application, gratuit). */
@Injectable()
export class MailService implements OnApplicationBootstrap {
  private readonly log = new Logger('E-mail');
  private readonly cfg: MailConfig;
  private transport: Transporter | null = null;

  constructor(config: ConfigService) {
    this.cfg = config.getOrThrow<MailConfig>('mail');
    if (this.cfg.user && this.cfg.pass) {
      this.transport = createTransport({
        host: this.cfg.host, port: this.cfg.port, secure: this.cfg.port === 465, requireTLS: this.cfg.port !== 465,
        auth: { user: this.cfg.user, pass: this.cfg.pass }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
      });
    }
  }

  get mode(): MailMode {
    if (this.transport) return 'smtp';
    return this.cfg.console ? 'console' : 'off';
  }

  onApplicationBootstrap() {
    if (this.mode === 'smtp') {
      this.transport!.verify().then(
        () => this.log.log(`Envoi prêt (${this.cfg.host})`),
        (e: Error) => this.log.error(`Connexion SMTP refusée, aucun code ne partira : ${e.message}`),
      );
    } else if (this.mode === 'console') this.log.warn('SMTP_USER et SMTP_PASS vides : les codes s’affichent dans cette fenêtre.');
    else this.log.warn('SMTP_USER et SMTP_PASS vides : inscription, mot de passe oublié et codes désactivés.');
  }

  /** Faux pour les adresses de démonstration, qui n'existent pas. */
  canDeliver(email: string): boolean {
    return this.mode !== 'off' && !this.cfg.exemptDomains.includes(email.split('@').pop()!.toLowerCase());
  }

  /** Adresses qui reçoivent vraiment ; si aucune (admin@safelens.tn n'existe pas), la boîte qui envoie. */
  reachable(emails: string[]): string[] {
    const real = emails.filter((e) => this.canDeliver(e));
    return real.length || !this.cfg.user ? real : [this.cfg.user];
  }

  assertReady() {
    if (this.mode === 'off') {
      throw new ServiceUnavailableException({ statusCode: 503, code: 'mail_off', message: 'L’envoi d’e-mails n’est pas configuré. Contactez un administrateur.' });
    }
  }

  /** Envoie et signale l'échec à l'appelant. */
  async send(to: string, mail: Mail): Promise<void> {
    if (!this.canDeliver(to)) return;
    if (this.mode === 'console') {
      this.log.warn(`À ${to}\n----------\n${mail.text}\n----------`);
      return;
    }
    try {
      await this.transport!.sendMail({ from: this.cfg.from || `DerrickSafe <${this.cfg.user}>`, to, ...mail });
    } catch (e) {
      this.log.error(`Échec de l'envoi : ${(e as Error).message}`);
      throw new BadGatewayException({ statusCode: 502, code: 'mail_failed', message: 'L’e-mail n’a pas pu partir. Réessayez dans un instant.' });
    }
  }

  /** Envoie sans attendre et sans jamais faire échouer l'action (messages d'information). */
  post(to: string, mail: Mail): void {
    void this.send(to, mail).catch(() => undefined);
  }
}
