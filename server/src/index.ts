import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import bcrypt from 'bcryptjs';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { AmiClient } from './ami.js';
import { syncAgentsToAsterisk } from './asteriskSync.js';
import { CallTracker } from './callTracker.js';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { realtime } from './realtime.js';
import { agentRoutes } from './routes/agents.js';
import { authRoutes, randomSecret } from './routes/auth.js';
import { callRoutes } from './routes/calls.js';
import { companyRoutes } from './routes/companies.js';
import { contactRoutes } from './routes/contacts.js';
import { internalRoutes } from './routes/internal.js';
import { reportRoutes } from './routes/reports.js';
import { runMonthlyReports } from './reports.js';
import { settingsRoutes } from './routes/settings.js';

export type TokenPayload = { id: number; username: string; isAdmin: boolean };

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

const app = Fastify({ logger: { level: 'info' } });
const ami = new AmiClient(config.ami);
const tracker = new CallTracker(ami);

await app.register(cors, { origin: config.corsOrigin.split(',') });
await app.register(jwt, { secret: config.jwtSecret, sign: { expiresIn: '12h' } });
await app.register(websocket);

app.decorate('auth', async (req: FastifyRequest, reply: FastifyReply) => {
  try {
    await req.jwtVerify();
  } catch {
    return reply.code(401).send({ error: 'Non authentifié' });
  }
});
app.decorate('adminOnly', async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user?.isAdmin) return reply.code(403).send({ error: 'Réservé aux administrateurs' });
});

// Temps réel : événements d'appels, présence, contacts
app.get<{ Querystring: { token?: string } }>('/ws', { websocket: true }, (socket, req) => {
  try {
    const user = app.jwt.verify<TokenPayload>(req.query.token ?? '');
    realtime.add(user.id, socket);
  } catch {
    socket.close(4001, 'unauthorized');
  }
});

app.get('/health', async () => ({ ok: true, ami: ami.connected }));

await app.register(authRoutes);
await app.register(agentRoutes, { ami });
await app.register(contactRoutes);
await app.register(callRoutes, { tracker });
await app.register(internalRoutes, { tracker });
await app.register(settingsRoutes);
await app.register(companyRoutes);
await app.register(reportRoutes);

await migrate();

// Premier démarrage : création du compte administrateur
const { rows } = await pool.query('SELECT count(*)::int AS n FROM agents');
if (rows[0].n === 0) {
  await pool.query(
    `INSERT INTO agents (username, display_name, password_hash, sip_password, is_admin)
     VALUES ($1, 'Administrateur', $2, $3, true)`,
    [config.admin.username, await bcrypt.hash(config.admin.password, 10), randomSecret()],
  );
  app.log.info(`Compte admin "${config.admin.username}" créé`);
}

ami.on('connected', () => syncAgentsToAsterisk(ami).catch((e) => app.log.error(e)));
await syncAgentsToAsterisk(ami);
tracker.start();
ami.start();

await app.listen({ port: config.port, host: config.host });

// Rapports mensuels automatiques (si activés dans Réglages et SMTP configuré) : vérification toutes les 30 min
const reportsTick = () => runMonthlyReports(app.log).catch((e) => app.log.error(e));
setTimeout(reportsTick, 60_000);
setInterval(reportsTick, 30 * 60_000);
