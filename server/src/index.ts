import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { AmiClient } from './ami.js';
import { syncAgentsToAsterisk } from './asteriskSync.js';
import { CallTracker } from './callTracker.js';
import { config } from './config.js';
import { adminOnly } from './guards.js';
import { logger, moduleLog, setLogLevel } from './log.js';
import { logRoutes } from './routes/logs.js';
import { getSettings } from './settings.js';
import { migrate, pool } from './db.js';
import { realtime } from './realtime.js';
import { agentRoutes } from './routes/agents.js';
import { brandingRoutes } from './routes/branding.js';
import { activeAgent, authRoutes, hashPassword, randomSecret } from './routes/auth.js';
import { callRoutes } from './routes/calls.js';
import { companyRoutes } from './routes/companies.js';
import { contactRoutes } from './routes/contacts.js';
import { downloadRoutes } from './routes/downloads.js';
import { importRoutes } from './routes/import.js';
import { internalRoutes } from './routes/internal.js';
import { LineMonitor } from './lineMonitor.js';
import { purgeOldData } from './retention.js';
import { reportRoutes } from './routes/reports.js';
import { runMonthlyReports } from './reports.js';
import { settingsRoutes } from './routes/settings.js';

/** tv = version des jetons de l'agent (cf. agents.token_version) : changer le mot de passe invalide les anciens jetons */
export type TokenPayload = { id: number; username: string; isAdmin: boolean; tv?: number; purpose?: 'mfa' };

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: TokenPayload;
    user: TokenPayload;
  }
}
declare module 'fastify' {
  interface FastifyInstance {
    auth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    adminOnly: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

// trustProxy : seuls les proxys locaux (nginx/Caddy) sont crus ; un client direct ne peut pas choisir son adresse (anti-devinette)
const app = Fastify({ loggerInstance: logger, trustProxy: config.trustProxy, disableRequestLogging: true });

// Requêtes HTTP : niveau debug (erreurs serveur en error), avec l'agent concerné
app.addHook('onResponse', async (req, reply) => {
  const fields = { mod: 'http', method: req.method, url: req.url.replace(/token=[^&]+/, 'token=…'), status: reply.statusCode, ms: Math.round(reply.elapsedTime), agent: req.user?.username };
  if (reply.statusCode >= 500) req.log.error(fields, 'Erreur serveur');
  else req.log.debug(fields, 'Requête');
});
const ami = new AmiClient(config.ami);
const tracker = new CallTracker(ami);
const line = new LineMonitor(ami, moduleLog('line'));

// Content-Disposition lisible par l'appli : elle reprend le nom de fichier choisi par le serveur (exports CSV)
await app.register(cors, { origin: config.corsOrigin.split(','), exposedHeaders: ['Content-Disposition'] });
await app.register(jwt, { secret: config.jwtSecret, sign: { expiresIn: '12h' } });
await app.register(websocket);

app.decorate('auth', async (req: FastifyRequest, reply: FastifyReply) => {
  try {
    await req.jwtVerify();
    // Le jeton ne suffit pas : l'agent doit toujours être actif (droits relus en base)
    const agent = await activeAgent(req.user.id, req.user.tv, req.user.purpose);
    if (!agent) throw new Error('agent inactif');
    req.user.isAdmin = agent.isAdmin;
  } catch {
    return reply.code(401).send({ error: 'Non authentifié' });
  }
});
app.decorate('adminOnly', adminOnly);

// Rejet de promesse non géré : journalisé au lieu de faire planter le processus
process.on('unhandledRejection', (err) => app.log.error({ mod: 'process', error: String((err as Error)?.stack ?? err) }, 'Promesse rejetée non gérée'));

// Temps réel : événements d'appels, présence, contacts
app.get<{ Querystring: { token?: string } }>('/ws', { websocket: true }, async (socket, req) => {
  try {
    const token = app.jwt.verify<TokenPayload>(req.query.token ?? '');
    const user = await activeAgent(token.id, token.tv, token.purpose);
    if (!user) throw new Error('agent inactif');
    // Fermée pendant la vérification : ne pas l'enregistrer (son « close » est déjà passé)
    if (socket.readyState !== socket.OPEN) return;
    realtime.add(user.id, socket, { agent: user.username, ip: req.ip, ua: req.headers['user-agent'] });
  } catch {
    app.log.warn({ mod: 'realtime', ip: req.ip }, 'Connexion temps réel refusée (jeton invalide, expiré ou agent désactivé)');
    socket.close(4001, 'unauthorized');
  }
});

app.get('/health', async (_req, reply) => {
  const db = await pool.query('SELECT 1').then(() => true, () => false);
  return reply.code(db ? 200 : 503).send({ ok: db, db, ami: ami.connected, line: line.state.ok });
});

/** État de la ligne OVH (bandeau d'alerte dans l'appli). */
app.get('/line', { preHandler: app.auth }, async () => line.state);

await app.register(authRoutes);
await app.register(agentRoutes, { ami });
await app.register(contactRoutes);
await app.register(callRoutes, { tracker });
await app.register(internalRoutes, { tracker });
await app.register(settingsRoutes);
await app.register(brandingRoutes);
await app.register(companyRoutes);
await app.register(reportRoutes);
await app.register(importRoutes);
await app.register(logRoutes);
await app.register(downloadRoutes);

// Base injoignable au démarrage (PostgreSQL qui démarre ou redémarre) : nouvelles tentatives, attente croissante bornée à 30 s,
// puis abandon (~4 min) pour que systemd / Docker voient l'échec (schema.sql cassé = erreur permanente)
const MIGRATE_MAX_ATTEMPTS = 10;
for (let attempt = 1; ; attempt++) {
  try {
    await migrate();
    break;
  } catch (err) {
    if (attempt >= MIGRATE_MAX_ATTEMPTS) {
      app.log.error({ mod: 'db', error: String(err), attempt }, 'Migration impossible, arrêt du serveur');
      process.exit(1);
    }
    const waitMs = Math.min(1000 * 2 ** (attempt - 1), 30_000);
    app.log.error({ mod: 'db', error: String(err), attempt }, `Base de données injoignable, nouvelle tentative dans ${waitMs / 1000} s`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}
setLogLevel((await getSettings()).logLevel);
await realtime.loadPresence();
realtime.startHeartbeat();

// Premier démarrage : création du compte administrateur.
// Les agents désactivés comptent : leurs identifiants ne sont jamais réutilisés, un admin désactivé se réactive depuis l'équipe.
const { rows } = await pool.query('SELECT count(*)::int AS n FROM agents');
if (rows[0].n === 0) {
  await pool.query(
    `INSERT INTO agents (username, display_name, password_hash, sip_password, is_admin)
     VALUES ($1, 'Administrateur', $2, $3, true)`,
    [config.admin.username, await hashPassword(config.admin.password), randomSecret()],
  );
  app.log.info(`Compte admin "${config.admin.username}" créé`);
}

ami.on('connected', () => syncAgentsToAsterisk(ami).catch((e) => app.log.error(e)));
// Un échec (dossier non inscriptible...) ne doit pas empêcher l'API de démarrer
await syncAgentsToAsterisk(ami).catch((e) => app.log.error(e));
tracker.start();
line.start();
ami.start();

await app.listen({ port: config.port, host: config.host });

// Rapports mensuels automatiques (si activés dans Réglages et SMTP configuré) : vérification toutes les 30 min
// Durée de conservation (RGPD) : purge quotidienne
let lastPurge = 0;
const reportsTick = () => {
  runMonthlyReports(moduleLog('reports')).catch((e) => app.log.error(e));
  if (Date.now() - lastPurge > 24 * 3600_000) {
    // Horodatage posé seulement après succès : une purge échouée est retentée au prochain passage (30 min)
    purgeOldData(moduleLog('retention'))
      .then(() => {
        lastPurge = Date.now();
      })
      .catch((e) => app.log.error(e));
  }
};
setTimeout(reportsTick, 60_000);
setInterval(reportsTick, 30 * 60_000);
