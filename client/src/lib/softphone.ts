import {
  Invitation,
  Inviter,
  Registerer,
  RegistererState,
  RequestPendingError,
  Session,
  SessionState,
  UserAgent,
  Web,
} from 'sip.js';
import type { SipConfig } from './api';
import { CLAIM_HEADER } from './brand';
import { createBackoff } from './backoff';
import { toDialable } from './format';
import { logger } from './logger';
import { callErrorMessage, sipStatusMessage, transferOutcome } from './sipErrors';

/** Journaux de SIP.js renvoyés vers le journal de l'appli (trace = messages SIP complets). */
const sipLog = (level: string, category: string, _label: string | undefined, content: string) => {
  if (level === 'error') logger.error(`SIP ${category} : ${content}`);
  else if (level === 'warn') logger.warn(`SIP ${category} : ${content}`);
  else logger.trace(`SIP ${category} : ${content}`);
};

const REGISTER_ERROR = 'Inscription à la ligne refusée';
/** Délai max. sans issue finale d'un transfert (NOTIFY sipfrag absent ou mal formé) avant de le déclarer échoué. */
const TRANSFER_TIMEOUT_MS = 30_000;

export type PhoneCall = {
  state: 'incoming' | 'calling' | 'active';
  direction: 'in' | 'out';
  number: string;
  displayName: string;
  answeredAt: number | null;
  muted: boolean;
  held: boolean;
  /** Appel sortant : le correspondant sonne (180/183 reçu) */
  ringing?: boolean;
};

export type PhoneState = { registered: boolean; call: PhoneCall | null; error: string | null };

/**
 * Softphone WebRTC : une ligne, un appel à la fois.
 * Toute la logique SIP est ici ; l'interface ne fait qu'appeler ces méthodes.
 */
export class Softphone {
  private ua: UserAgent;
  private registerer: Registerer;
  private session: Session | null = null;
  private audio = new Audio();
  private state: PhoneState = { registered: false, call: null, error: null };
  private stopped = false;
  private backoff = createBackoff();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  // Attente/transfert en cours : évite les doubles REFER / re-INVITE simultanés
  private controlBusy = false;
  private transferTimer: ReturnType<typeof setTimeout> | undefined;

  // Retour du réseau : on n’attend pas la fin du délai de reconnexion
  private onOnline = () => {
    if (this.stopped || this.ua.isConnected()) return;
    logger.info('Réseau rétabli, reconnexion immédiate');
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.backoff.reset();
    this.scheduleReconnect(0);
  };

  constructor(private cfg: SipConfig, private onChange: (s: PhoneState) => void) {
    this.audio.autoplay = true;
    this.ua = new UserAgent({
      uri: UserAgent.makeURI(`sip:${cfg.username}@${cfg.domain}`),
      transportOptions: { server: cfg.wsUrl },
      authorizationUsername: cfg.username,
      authorizationPassword: cfg.password,
      logLevel: 'debug',
      logBuiltinEnabled: false,
      logConnector: sipLog,
      sessionDescriptionHandlerFactoryOptions: {
        peerConnectionConfiguration: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] },
      },
      delegate: {
        onInvite: (inv) => this.onInvite(inv),
        onConnect: () => {
          logger.info('Connecté au serveur téléphonique', { wsUrl: cfg.wsUrl });
          this.backoff.reset();
          this.register();
        },
        onDisconnect: (error) => {
          logger.warn('Déconnecté du serveur téléphonique, reconnexion…', { error: error ? String(error) : undefined });
          this.set({ registered: false });
          this.scheduleReconnect();
        },
      },
    });
    this.registerer = new Registerer(this.ua, { expires: 300 });
    this.registerer.stateChange.addListener((s) => {
      logger.info(`Ligne : ${s === RegistererState.Registered ? 'connectée (prête à sonner)' : s}`, { agent: cfg.username });
      this.set({ registered: s === RegistererState.Registered });
      // Inscription perdue (rafraîchissement raté) alors que le WebSocket reste connecté : on réessaie
      if (s === RegistererState.Unregistered && !this.stopped) this.scheduleReconnect();
    });
    window.addEventListener('online', this.onOnline);
  }

  async start() {
    try {
      await this.ua.start();
    } catch (e) {
      logger.error('Serveur téléphonique injoignable', { wsUrl: this.cfg.wsUrl, error: String(e) });
      this.set({ error: 'Serveur téléphonique injoignable' });
      this.scheduleReconnect();
    }
  }

  /** Inscription (REGISTER) ; en cas de refus ou d'échec, erreur affichée et nouvelle tentative. */
  private register() {
    // Après une reconnexion le Registerer peut déjà être « Registered » et ne rien réémettre : on se fie à l'acceptation du REGISTER
    const fail = () => {
      this.set({ error: REGISTER_ERROR });
      this.scheduleReconnect();
    };
    void this.registerer
      .register({
        requestDelegate: {
          onAccept: () => {
            this.backoff.reset();
            this.set({ registered: true });
          },
          onReject: (res) => {
            logger.error(REGISTER_ERROR, { code: res.message.statusCode, reason: res.message.reasonPhrase });
            fail();
          },
        },
      })
      .catch((e) => {
        // Un REGISTER est déjà en cours (rafraîchissement interne) : son issue décidera, pas d'erreur à afficher
        if (e instanceof RequestPendingError) return;
        logger.error(REGISTER_ERROR, { error: String(e) });
        fail();
      });
  }

  /** Nouvelle tentative (reconnexion ou inscription) avec délai croissant, jusqu'au succès (ou à l'arrêt). */
  private scheduleReconnect(delay = this.backoff.next()) {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.stopped) return;
      if (this.ua.isConnected()) this.register();
      else this.ua.reconnect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  async stop() {
    this.stopped = true;
    window.removeEventListener('online', this.onOnline);
    clearTimeout(this.retryTimer);
    this.hangup(); // ne pas laisser un correspondant en attente (déconnexion, démontage)
    await this.registerer.unregister().catch(() => {});
    await this.ua.stop();
  }

  async dial(input: string) {
    const target = toDialable(input);
    if (!target || this.session) return;
    if (!this.state.registered) {
      this.set({ error: 'La ligne n’est pas encore connectée' });
      return;
    }
    const uri = UserAgent.makeURI(`sip:${target}@${this.cfg.domain}`);
    if (!uri) return;
    const inviter = new Inviter(this.ua, uri, {
      sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
    });
    logger.info('Appel sortant', { number: target });
    this.track(inviter, { state: 'calling', direction: 'out', number: input, displayName: '' });
    await inviter
      .invite({
        requestDelegate: {
          onProgress: () => this.setCall({ ringing: true }),
          onReject: (res) => {
            const code = res.message.statusCode ?? 0;
            // 487 : réponse au CANCEL de l'agent lui-même (raccroché avant la réponse), pas une erreur
            if (code !== 487) {
              logger.warn('Appel sortant refusé', { number: target, code, reason: res.message.reasonPhrase });
              this.set({ error: sipStatusMessage(code) });
            }
            this.end(inviter);
          },
        },
      })
      .catch((e) => {
        logger.error('Appel sortant impossible', { number: target, error: String(e) });
        this.set({ error: callErrorMessage(e) });
        this.end(inviter);
      });
  }

  async answer() {
    // Sans effet si déjà décroché (double clic, F9 répété, prise depuis Android)
    if (this.session instanceof Invitation && this.session.state === SessionState.Initial && this.state.call?.state === 'incoming') {
      logger.info('Décroché', { number: this.state.call.number });
      try {
        await this.session.accept({ sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } } });
      } catch (e) {
        logger.error('Impossible de décrocher', { error: String(e) });
        this.set({ error: callErrorMessage(e) });
      }
    }
  }

  hangup() {
    const s = this.session;
    if (!s) return;
    logger.info(s.state === SessionState.Established ? 'Raccroché' : 'Appel refusé / annulé', { state: s.state });
    if (s.state === SessionState.Established) void s.bye();
    else if (s instanceof Inviter) void s.cancel();
    else if (s instanceof Invitation) void s.reject();
  }

  toggleMute() {
    const call = this.state.call;
    if (!call || !this.sdh) return;
    logger.debug(call.muted ? 'Micro réactivé' : 'Micro coupé');
    this.sdh.enableSenderTracks(call.muted);
    this.setCall({ muted: !call.muted });
  }

  async toggleHold() {
    const call = this.state.call;
    if (!call || !this.session || call.state !== 'active' || this.controlBusy) return;
    this.controlBusy = true;
    const hold = !call.held;
    logger.debug(hold ? 'Mise en attente' : 'Reprise');
    this.session.sessionDescriptionHandlerOptionsReInvite = { hold } as Web.SessionDescriptionHandlerOptions;
    const s = this.session;
    await s.invite().then(() => this.session === s && this.setCall({ held: hold }), () => {}).finally(() => (this.controlBusy = false));
  }

  dtmf(tone: string) {
    logger.debug('Touche envoyée', { tone });
    this.sdh?.sendDtmf(tone);
  }

  /**
   * Transfert direct vers un collègue. `agent` est son identifiant, utilisé tel quel (extension interne de
   * `[from-agents]`) : pas de `toDialable`, qui effacerait les lettres d'un identifiant comme « bruno2 ».
   * Asterisk n'envoie pas de BYE après un transfert réussi : c'est le NOTIFY sipfrag 2xx qui libère l'agent.
   */
  transfer(agent: string) {
    const uri = UserAgent.makeURI(`sip:${agent}@${this.cfg.domain}`);
    const s = this.session;
    logger.info('Transfert', { agent });
    if (!uri || s?.state !== SessionState.Established || this.controlBusy) return;
    this.controlBusy = true;
    let settled = false; // issue finale connue : fail et le délai de garde ne s'appliquent plus
    const settle = () => {
      settled = true;
      clearTimeout(this.transferTimer);
    };
    const fail = (reason: string) => {
      if (settled) return;
      settle();
      logger.error('Transfert impossible', { agent, reason });
      this.controlBusy = false;
      if (this.session === s) this.set({ error: 'Transfert impossible' });
    };
    this.transferTimer = setTimeout(() => this.session === s && fail('aucun résultat reçu'), TRANSFER_TIMEOUT_MS);
    s.refer(uri, {
      requestDelegate: { onReject: (r) => fail(`REFER refusé (${r.message.statusCode})`) },
      // Avec ce rappel, le NOTIFY n'est plus accepté automatiquement par SIP.js
      onNotify: (n) => {
        void n.accept();
        const outcome = transferOutcome(n.request.body);
        if (outcome === 'failed') fail(`NOTIFY ${n.request.body.trim()}`);
        else if (outcome === 'done') {
          settle();
          if (this.session !== s) return;
          logger.info('Transfert abouti, appel quitté', { agent });
          this.hangup();
        } else if (/^terminated/i.test(n.request.getHeader('Subscription-State')?.trim() ?? '')) fail('NOTIFY terminé sans résultat');
      },
    }).catch((e) => fail(String(e)));
  }

  private get sdh() {
    return this.session?.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
  }

  private onInvite(inv: Invitation) {
    if (this.session) {
      logger.warn('Appel refusé : déjà en ligne', { from: inv.remoteIdentity.uri.user });
      void inv.reject({ statusCode: 486 }); // déjà en ligne
      return;
    }
    logger.info('Appel reçu par l’appli (INVITE)', {
      from: inv.remoteIdentity.uri.user,
      name: inv.remoteIdentity.displayName,
      sipCallId: inv.request.callId,
      claim: !!inv.request.getHeader(CLAIM_HEADER),
    });
    const id = inv.remoteIdentity;
    const name = id.displayName && !/^(anonymous|unknown)$/i.test(id.displayName) ? id.displayName : '';
    this.track(inv, { state: 'incoming', direction: 'in', number: id.uri.user ?? '', displayName: name });
    // Appel pris depuis la notification Android : déjà accepté par l'utilisateur
    if (inv.request.getHeader(CLAIM_HEADER)) void this.answer();
  }

  private track(session: Session, call: Omit<PhoneCall, 'answeredAt' | 'muted' | 'held'>) {
    this.session = session;
    this.controlBusy = false;
    this.state = { ...this.state, error: null };
    this.set({ call: { ...call, answeredAt: null, muted: false, held: false } });
    // Surveillance du média : transport coupé et BYE perdu, l'appel resterait « actif » et bloquerait la ligne
    let stopWatch = () => {};
    session.stateChange.addListener((s) => {
      logger.debug(`Appel : ${s}`);
      if (s === SessionState.Established) {
        logger.info('En communication');
        const pc = this.sdh?.peerConnection;
        if (pc) {
          const onIce = () => {
            if (pc.iceConnectionState !== 'failed' || this.session !== session) return;
            logger.warn('Média perdu (ICE en échec) : appel terminé');
            this.hangup();
            this.end();
          };
          pc.addEventListener('iceconnectionstatechange', onIce);
          stopWatch = () => pc.removeEventListener('iceconnectionstatechange', onIce);
        }
        const remote = this.sdh?.remoteMediaStream;
        if (remote) {
          this.audio.srcObject = remote;
          void this.audio.play().catch((e) => logger.error('Son de l’appel bloqué par le navigateur', { error: String(e) }));
        }
        this.setCall({ state: 'active', answeredAt: Date.now() });
      } else if (s === SessionState.Terminated) {
        logger.info('Appel terminé');
        stopWatch();
        this.end(session);
      }
    });
  }

  // `from` : session d'origine ; ignoré si un autre appel l'a remplacée entre-temps
  private end(from?: Session) {
    if (from && this.session !== from) return;
    this.session = null;
    this.controlBusy = false;
    clearTimeout(this.transferTimer);
    this.audio.srcObject = null;
    this.set({ call: null });
  }

  private setCall(patch: Partial<PhoneCall>) {
    if (this.state.call) this.set({ call: { ...this.state.call, ...patch } });
  }

  private set(patch: Partial<PhoneState>) {
    this.state = { ...this.state, ...patch, error: patch.error ?? (patch.registered ? null : this.state.error) };
    this.onChange(this.state);
  }
}
