import { createHash, timingSafeEqual } from 'node:crypto';
import { PASSWORD_ERROR, validPassword } from './password.js';

const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Variable d'environnement manquante : ${name}`);
  return v;
};

/** Valeurs d'exemple connues (.env.example, défauts courants) : refusées en production. */
const PLACEHOLDERS = ['change-moi', 'changeme', 'change-me', 'a-changer', 'changeit', 'secret', 'password', 'admin', 'openhotline'];
/** Longueur minimale des secrets machine (JWT, jeton interne, AMI). */
const MIN_SECRET_LENGTH = 16;

/**
 * Secret obligatoire en production : valeur de développement, valeur d'exemple ou valeur trop faible refusées.
 * `isStrong` remplace la règle de longueur par défaut (ex. mot de passe humain).
 */
const secret = (
  name: string,
  devDefault: string,
  isStrong: (v: string) => boolean = (v) => v.length >= MIN_SECRET_LENGTH,
  weakMessage = `${MIN_SECRET_LENGTH} caractères minimum`,
): string => {
  const v = env(name, devDefault);
  if (process.env.NODE_ENV !== 'production') return v;
  if (v === devDefault || PLACEHOLDERS.includes(v.trim().toLowerCase())) {
    throw new Error(`${name} doit être défini (valeur par défaut ou d'exemple interdite en production)`);
  }
  if (!isStrong(v)) throw new Error(`${name} trop faible : ${weakMessage} (ex. openssl rand -hex 24)`);
  return v;
};

/** Comparaison en temps constant du jeton interne (empreintes de même longueur). */
export const isInternalToken = (v: unknown): boolean => {
  const h = (x: string) => createHash('sha256').update(x).digest();
  return typeof v === 'string' && timingSafeEqual(h(v), h(config.internalToken));
};

const corsOrigin = env('CORS_ORIGIN', 'http://localhost:5173');

/** Application Android (facultatif) : empreintes SHA-256 du certificat de signature, « AA:BB:... » séparées par des virgules. */
const androidPackage = env('ANDROID_PACKAGE', '').trim();
/** Empreinte SHA-256 valide : 32 octets hexadécimaux séparés par « : ». */
const FINGERPRINT_RE = /^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/;
const androidCertSha256 = env('ANDROID_CERT_SHA256', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .filter((s) => FINGERPRINT_RE.test(s) || (console.warn(`ANDROID_CERT_SHA256 : empreinte ignorée (format AA:BB:... sur 32 octets attendu) : ${s}`), false));
/** Origine WebAuthn d'une app Android : « android:apk-key-hash: » + empreinte en base64url sans padding. */
export const androidOrigin = (fingerprint: string): string =>
  `android:apk-key-hash:${Buffer.from(fingerprint.replace(/:/g, ''), 'hex').toString('base64url')}`;

/** Identifiant de site WebAuthn : WEBAUTHN_RP_ID, sinon l'hôte de la première origine de CORS_ORIGIN ; vide si indéductible. */
const rpId = (() => {
  const explicit = env('WEBAUTHN_RP_ID', '');
  if (explicit) return explicit;
  try {
    return new URL(corsOrigin.split(',')[0].trim()).hostname;
  } catch {
    console.warn('Passkeys désactivées : WEBAUTHN_RP_ID absent et CORS_ORIGIN n’est pas une URL');
    return '';
  }
})();

export const config = {
  port: Number(env('PORT', '3000')),
  host: env('HOST', '0.0.0.0'),
  // Proxys approuvés pour X-Forwarded-For (syntaxe proxy-addr : IP, CIDR, loopback/linklocal/uniquelocal, séparés par des virgules)
  trustProxy: env('TRUST_PROXY', 'loopback,uniquelocal'),
  databaseUrl: env('DATABASE_URL', 'postgres://openhotline:openhotline@localhost:5432/openhotline'),
  jwtSecret: secret('JWT_SECRET', 'dev-secret-a-changer'),
  corsOrigin,
  // WebAuthn (passkeys) : par défaut déduit de CORS_ORIGIN si vide (première origine pour l'identifiant du site)
  webauthn: {
    rpId,
    origins: [
      ...(env('WEBAUTHN_ORIGIN', '') || corsOrigin).split(',').map((o) => o.trim()),
      ...(androidPackage ? androidCertSha256.map(androidOrigin) : []),
    ],
    // Vide : nom affiché en vigueur (cf. mfa.ts, rpName)
    rpName: env('WEBAUTHN_RP_NAME', ''),
  },
  android: { package: androidPackage, certSha256: androidCertSha256 },
  internalToken: secret('INTERNAL_TOKEN', 'dev-internal-token'),
  admin: {
    username: env('ADMIN_USERNAME', 'admin'),
    password: secret('ADMIN_PASSWORD', 'admin', validPassword, PASSWORD_ERROR),
  },
  ami: {
    host: env('AMI_HOST', 'localhost'),
    port: Number(env('AMI_PORT', '5038')),
    user: env('AMI_USER', 'openhotline'),
    password: secret('AMI_PASSWORD', 'openhotline'),
  },
  // Infos SIP transmises au client après connexion
  sip: {
    wsUrl: env('SIP_WS_URL', 'ws://localhost:8088/ws'),
    domain: env('SIP_DOMAIN', 'localhost'),
  },
  // Dossier partagé avec Asterisk (generated/pjsip_agents.conf)
  asteriskGeneratedDir: env('ASTERISK_GENERATED_DIR', './asterisk-generated'),
  defaultCountryCode: env('DEFAULT_COUNTRY_CODE', '33'),
  // Partagés avec Asterisk : messages vocaux (écrits par Asterisk) et annonces (écrites par l'API)
  voicemailDir: env('VOICEMAIL_DIR', './data/voicemail'),
  greetingsDir: env('GREETINGS_DIR', './data/greetings'),
  // Logo choisi dans Réglages > Apparence : à côté des annonces par défaut (déjà persistant et sauvegardé)
  brandingDir: env('BRANDING_DIR', env('GREETINGS_DIR', './data/greetings')),
  // Journaux techniques en fichiers (cf. log.ts) et niveau au démarrage (ensuite : Réglages)
  logDir: env('LOG_DIR', './data/logs'),
  logLevel: env('LOG_LEVEL', 'info'),
  ffmpegPath: env('FFMPEG_PATH', 'ffmpeg'),
  // Applis Windows et Android (routes/downloads.ts) : servies depuis DOWNLOADS_DIR si présentes (ex. applis à la
  // marque), sinon redirection vers RELEASES_URL (vide : dernière release GitHub du projet)
  downloads: {
    dir: env('DOWNLOADS_DIR', '../livrables'),
    releasesUrl: (env('RELEASES_URL', '') || 'https://github.com/quentinpn/openhotline/releases/latest/download').replace(/\/+$/, ''),
  },
  // Envoi des rapports mensuels par e-mail (facultatif : sans SMTP_HOST, pas d'envoi)
  smtp: {
    host: env('SMTP_HOST', ''),
    port: Number(env('SMTP_PORT', '587')),
    user: env('SMTP_USER', ''),
    password: env('SMTP_PASSWORD', ''),
    // Vide : expéditeur « <nom affiché> <hotline@localhost> » (cf. mailer.ts)
    from: env('SMTP_FROM', ''),
  },
};
