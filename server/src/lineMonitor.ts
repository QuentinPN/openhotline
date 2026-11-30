import type { AmiClient, AmiMessage } from './ami.js';
import { brandName } from './branding.js';
import { sendMail, smtpConfigured } from './mailer.js';
import { realtime } from './realtime.js';
import { getSettings } from './settings.js';

export type LineState = { ok: boolean | null; since: string; detail: string };

/** Délai avant d'alerter par e-mail (évite les alertes sur une simple coupure de quelques secondes). */
const ALERT_AFTER_MS = Number(process.env.LINE_ALERT_DELAY_SEC ?? 180) * 1000;

/**
 * Surveille l'inscription de la ligne SIP (et la connexion à Asterisk).
 * Si la ligne tombe, plus aucun appel n'arrive : bandeau rouge dans l'appli et e-mail aux administrateurs.
 */
/** Délai après le démarrage avant de déclarer la ligne en panne si rien n'a été reçu (Asterisk injoignable). */
const INITIAL_CHECK_MS = Number(process.env.LINE_INITIAL_CHECK_SEC ?? 30) * 1000;

export class LineMonitor {
  state: LineState = { ok: null, since: new Date().toISOString(), detail: 'Vérification…' };
  private alerted = false;
  private alertTimer?: NodeJS.Timeout;

  constructor(private ami: AmiClient, private log: { info: (m: string, f?: Record<string, unknown>) => void; error: (m: string, f?: Record<string, unknown>) => void; debug: (m: string, f?: Record<string, unknown>) => void }) {}

  start() {
    this.ami.on('event', (e: AmiMessage) => {
      // Événement en direct, et réponse à la vérification périodique
      // Une seule inscription sortante configurée : celle de la ligne SIP (pjsip.conf, [trunk-reg])
      if (e.Event === 'Registry' && e.ChannelType === 'PJSIP') {
        this.update(e.Status === 'Registered', e.Cause || e.Status);
      }
      if (e.Event === 'OutboundRegistrationDetail' && e.ObjectName === 'trunk-reg') {
        this.update(e.Status === 'Registered', e.Status);
      }
    });
    this.ami.on('connected', () => this.check());
    this.ami.on('disconnected', () => this.update(false, 'Serveur téléphonique (Asterisk) injoignable'));
    setInterval(() => this.check(), 60_000).unref();
    // Asterisk jamais joignable depuis le démarrage : « disconnected » ne sera jamais émis, on ne reste pas en « Vérification… »
    setTimeout(() => {
      if (this.state.ok === null) this.update(false, 'Serveur téléphonique (Asterisk) injoignable');
    }, INITIAL_CHECK_MS).unref();
  }

  /** Motifs Asterisk traduits pour les agents. */
  static explain(status: string) {
    if (/reject|forbidden|401|403/i.test(status)) return 'refusée par l’opérateur : identifiant ou mot de passe SIP, ou restriction d’adresse IP';
    if (/unregistered|fail|timeout|408|503/i.test(status)) return 'pas de réponse du serveur de l’opérateur';
    return status || 'non inscrite';
  }

  private check() {
    if (!this.ami.connected) return;
    void this.ami.action({ Action: 'PJSIPShowRegistrationsOutbound' });
  }

  private update(ok: boolean, detail: string) {
    const explained = ok ? 'Ligne inscrite chez l’opérateur' : LineMonitor.explain(detail);
    if (this.state.ok === ok) {
      // Même état mais motif différent : l'affichage suit, sans relancer le délai d'alerte
      if (this.state.detail !== explained) {
        this.state = { ...this.state, detail: explained };
        realtime.broadcast('line', this.state);
      }
      return;
    }
    this.state = { ok, since: new Date().toISOString(), detail: explained };
    realtime.broadcast('line', this.state);
    this.log[ok ? 'info' : 'error'](`Ligne SIP : ${this.state.detail}`);
    clearTimeout(this.alertTimer);
    if (!ok) {
      this.alertTimer = setTimeout(() => void this.notify(false), ALERT_AFTER_MS).unref();
    } else if (this.alerted) {
      void this.notify(true);
    }
  }

  private async notify(ok: boolean) {
    const { alertEmails, timezone } = await getSettings();
    if (this.state.ok !== ok) return; // l'état a changé pendant l'attente : e-mail périmé
    if (!alertEmails.length || !smtpConfigured()) {
      if (ok) this.alerted = false;
      this.log.info('Alerte ligne non envoyée : aucun destinataire dans Réglages ou SMTP non configuré');
      return;
    }
    const when = new Date(this.state.since).toLocaleString('fr-FR', { timeZone: timezone });
    const name = await brandName();
    try {
      await sendMail({
        to: alertEmails,
        subject: ok ? `${name} : la ligne de la hotline est rétablie` : `⚠ ${name} : la ligne de la hotline ne reçoit plus d’appels`,
        html: ok
          ? `<p>La ligne SIP de la hotline est de nouveau inscrite depuis le ${when}. Les appels arrivent normalement.</p>`
          : `<p><strong>La ligne SIP de la hotline n'est plus inscrite depuis le ${when}</strong> : les appels n'arrivent plus.</p>
             <p>Motif indiqué par le serveur : ${this.state.detail}.</p>
             <p>Vérifier : identifiant et mot de passe SIP dans l'espace client de l'opérateur, restriction d'IP, état du serveur
             (<code>sudo asterisk -rx "pjsip show registrations"</code>).</p>`,
      });
      this.alerted = !ok;
      this.log.info(`Alerte « ligne ${ok ? 'rétablie' : 'coupée'} » envoyée`, { to: alertEmails });
    } catch (e) {
      this.log.error(`Alerte ligne non envoyée : ${(e as Error).message}`);
    }
  }
}
