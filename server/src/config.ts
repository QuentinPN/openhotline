import { createHash, timingSafeEqual } from 'node:crypto';

const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Variable d'environnement manquante : ${name}`);
  return v;
};

/** Secret obligatoire en production : la valeur de développement par défaut est refusée. */
const secret = (name: string, devDefault: string): string => {
  const v = env(name, devDefault);
  if (process.env.NODE_ENV === 'production' && v === devDefault) {
    throw new Error(`${name} doit être défini (valeur par défaut interdite en production)`);
  }
  return v;
};

/** Comparaison en temps constant du jeton interne (empreintes de même longueur). */
export const isInternalToken = (v: unknown): boolean => {
  const h = (x: string) => createHash('sha256').update(x).digest();
  return typeof v === 'string' && timingSafeEqual(h(v), h(config.internalToken));
};

export const config = {
  port: Number(env('PORT', '3000')),
  host: env('HOST', '0.0.0.0'),
  databaseUrl: env('DATABASE_URL', 'postgres://openhotline:openhotline@localhost:5432/openhotline'),
  jwtSecret: secret('JWT_SECRET', 'dev-secret-a-changer'),
  corsOrigin: env('CORS_ORIGIN', 'http://localhost:5173'),
  internalToken: secret('INTERNAL_TOKEN', 'dev-internal-token'),
  admin: {
    username: env('ADMIN_USERNAME', 'admin'),
    password: secret('ADMIN_PASSWORD', 'admin'),
  },
  ami: {
    host: env('AMI_HOST', 'localhost'),
    port: Number(env('AMI_PORT', '5038')),
    user: env('AMI_USER', 'openhotline'),
    password: env('AMI_PASSWORD', 'openhotline'),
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
  // Journaux techniques en fichiers (cf. log.ts) et niveau au démarrage (ensuite : Réglages)
  logDir: env('LOG_DIR', './data/logs'),
  logLevel: env('LOG_LEVEL', 'info'),
  ffmpegPath: env('FFMPEG_PATH', 'ffmpeg'),
  // Envoi des rapports mensuels par e-mail (facultatif : sans SMTP_HOST, pas d'envoi)
  smtp: {
    host: env('SMTP_HOST', ''),
    port: Number(env('SMTP_PORT', '587')),
    user: env('SMTP_USER', ''),
    password: env('SMTP_PASSWORD', ''),
    from: env('SMTP_FROM', 'OpenHotline <hotline@localhost>'),
  },
};
