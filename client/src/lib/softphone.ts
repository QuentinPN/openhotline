import {
  Invitation,
  Inviter,
  Registerer,
  RegistererState,
  Session,
  SessionState,
  UserAgent,
  Web,
} from 'sip.js';
import type { SipConfig } from './api';
import { toDialable } from './format';

export type PhoneCall = {
  state: 'incoming' | 'calling' | 'active';
  direction: 'in' | 'out';
  number: string;
  displayName: string;
  answeredAt: number | null;
  muted: boolean;
  held: boolean;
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

  constructor(private cfg: SipConfig, private onChange: (s: PhoneState) => void) {
    this.audio.autoplay = true;
    this.ua = new UserAgent({
      uri: UserAgent.makeURI(`sip:${cfg.username}@${cfg.domain}`),
      transportOptions: { server: cfg.wsUrl },
      authorizationUsername: cfg.username,
      authorizationPassword: cfg.password,
      logLevel: 'warn',
      sessionDescriptionHandlerFactoryOptions: {
        peerConnectionConfiguration: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] },
      },
      delegate: {
        onInvite: (inv) => this.onInvite(inv),
        onConnect: () => void this.registerer.register().catch(() => {}),
        onDisconnect: () => {
          this.set({ registered: false });
          if (!this.stopped) setTimeout(() => this.ua.reconnect().catch(() => {}), 3000);
        },
      },
    });
    this.registerer = new Registerer(this.ua, { expires: 300 });
    this.registerer.stateChange.addListener((s) => this.set({ registered: s === RegistererState.Registered }));
  }

  async start() {
    try {
      await this.ua.start();
    } catch {
      this.set({ error: 'Serveur téléphonique injoignable' });
      setTimeout(() => !this.stopped && this.ua.reconnect().catch(() => {}), 3000);
    }
  }

  async stop() {
    this.stopped = true;
    await this.registerer.unregister().catch(() => {});
    await this.ua.stop();
  }

  async dial(input: string) {
    const target = toDialable(input);
    if (!target || this.session) return;
    const uri = UserAgent.makeURI(`sip:${target}@${this.cfg.domain}`);
    if (!uri) return;
    const inviter = new Inviter(this.ua, uri, {
      sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } },
    });
    this.track(inviter, { state: 'calling', direction: 'out', number: input, displayName: '' });
    await inviter.invite().catch(() => {
      this.micError();
      this.end();
    });
  }

  async answer() {
    if (this.session instanceof Invitation && this.state.call?.state === 'incoming') {
      try {
        await this.session.accept({ sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } } });
      } catch {
        this.micError();
      }
    }
  }

  private micError() {
    this.set({ error: 'Micro inaccessible : autorisez le micro pour OpenHotline puis réessayez' });
  }

  hangup() {
    const s = this.session;
    if (!s) return;
    if (s.state === SessionState.Established) void s.bye();
    else if (s instanceof Inviter) void s.cancel();
    else if (s instanceof Invitation) void s.reject();
  }

  toggleMute() {
    const call = this.state.call;
    if (!call || !this.sdh) return;
    this.sdh.enableSenderTracks(call.muted);
    this.setCall({ muted: !call.muted });
  }

  async toggleHold() {
    const call = this.state.call;
    if (!call || !this.session || call.state !== 'active') return;
    const hold = !call.held;
    this.session.sessionDescriptionHandlerOptionsReInvite = { hold } as Web.SessionDescriptionHandlerOptions;
    await this.session.invite().then(() => this.setCall({ held: hold }), () => {});
  }

  dtmf(tone: string) {
    this.sdh?.sendDtmf(tone);
  }

  /** Transfert direct vers un collègue (identifiant) ou un numéro externe. */
  transfer(target: string) {
    const uri = UserAgent.makeURI(`sip:${toDialable(target) || target}@${this.cfg.domain}`);
    if (uri && this.session?.state === SessionState.Established) void this.session.refer(uri);
  }

  private get sdh() {
    return this.session?.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
  }

  private onInvite(inv: Invitation) {
    if (this.session) {
      void inv.reject({ statusCode: 486 }); // déjà en ligne
      return;
    }
    const id = inv.remoteIdentity;
    const name = id.displayName && !/^(anonymous|unknown)$/i.test(id.displayName) ? id.displayName : '';
    this.track(inv, { state: 'incoming', direction: 'in', number: id.uri.user ?? '', displayName: name });
    // Appel pris depuis la notification Android : déjà accepté par l'utilisateur
    if (inv.request.getHeader('X-OpenHotline-Claim')) void this.answer();
  }

  private track(session: Session, call: Omit<PhoneCall, 'answeredAt' | 'muted' | 'held'>) {
    this.session = session;
    this.state = { ...this.state, error: null };
    this.set({ call: { ...call, answeredAt: null, muted: false, held: false } });
    session.stateChange.addListener((s) => {
      if (s === SessionState.Established) {
        const remote = this.sdh?.remoteMediaStream;
        if (remote) {
          this.audio.srcObject = remote;
          void this.audio.play().catch(() => {});
        }
        this.setCall({ state: 'active', answeredAt: Date.now() });
      } else if (s === SessionState.Terminated) {
        this.end();
      }
    });
  }

  private end() {
    this.session = null;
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
