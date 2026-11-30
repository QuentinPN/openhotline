import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyError, FastifyInstance } from 'fastify';
import { LOGO_MAX_BYTES, apiPrefix, getBranding, publicBranding, saveBranding, sniffImage, validateBranding, webManifest } from '../branding.js';
import { config } from '../config.js';
import { acceptRawBody, replaceFile } from '../files.js';
import { realtime } from '../realtime.js';

const logoPath = () => path.join(config.brandingDir, 'logo');
const NOT_AN_IMAGE = 'Image non reconnue : PNG, JPEG, WebP ou SVG';

/**
 * Le logo est servi sans authentification et peut être un SVG (donc contenir du script) : interdit de tout exécuter
 * ou charger s'il est ouvert directement, et pas de devinette du type par le navigateur. L'appli ne l'affiche que par <img>.
 */
const LOGO_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'X-Content-Type-Options': 'nosniff',
};

/** Marque (Réglages > Apparence) : lecture publique (écran de connexion, manifeste), écriture réservée aux administrateurs. */
export async function brandingRoutes(app: FastifyInstance) {
  // Le type réel est vérifié sur le contenu : le Content-Type annoncé sert seulement à accepter le corps brut
  acceptRawBody(app, /^(image\/|application\/octet-stream)/, LOGO_MAX_BYTES);
  // Refus du corps lui-même (trop lourd, type non accepté) : message lisible par l'administrateur
  app.setErrorHandler((err: FastifyError, _req, reply) => {
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.code(413).send({ error: `Logo trop lourd : ${LOGO_MAX_BYTES / 1024} Ko maximum` });
    if (err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return reply.code(415).send({ error: NOT_AN_IMAGE });
    return reply.send(err);
  });

  const admin = { preHandler: [app.auth, app.adminOnly] };

  /** Marque publique, diffusée aux clients connectés après chaque changement (appliquée sans recharger). */
  const broadcast = async () => {
    const b = publicBranding(await getBranding());
    realtime.broadcast('branding', b);
    return b;
  };

  app.get('/branding', async () => publicBranding(await getBranding()));

  app.put('/branding', admin, async (req, reply) => {
    try {
      const { name, preset, accent } = validateBranding(req.body, await getBranding());
      await saveBranding({ name, preset, accent });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    req.log.info({ mod: 'settings', agent: req.user.username }, 'Apparence modifiée');
    return broadcast();
  });

  app.get<{ Querystring: { v?: string } }>('/branding/logo', async (req, reply) => {
    const { logo } = await getBranding();
    if (!logo || !(await stat(logoPath()).then(() => true, () => false))) return reply.code(404).send({ error: 'Aucun logo' });
    return reply
      .headers(LOGO_HEADERS)
      .type(logo.type)
      // URL versionnée (?v=empreinte) : gardée en cache ; sans version, revalidée à chaque fois
      .header('Cache-Control', req.query.v === logo.v ? 'public, max-age=31536000, immutable' : 'no-cache')
      .send(createReadStream(logoPath()));
  });

  app.post('/branding/logo', admin, async (req, reply) => {
    const body = req.body;
    const image = Buffer.isBuffer(body) ? sniffImage(body) : null;
    if (!Buffer.isBuffer(body) || !image) return reply.code(400).send({ error: NOT_AN_IMAGE });
    // Enregistrement en base avant le renommage : si elle échoue, l'ancien logo reste en place avec ses type/version
    await replaceFile(logoPath(), async (tmp) => {
      await writeFile(tmp, body);
      await saveBranding({ logo: { ...image, v: createHash('sha256').update(body).digest('hex').slice(0, 16) } });
    });
    req.log.info({ mod: 'settings', agent: req.user.username }, 'Logo remplacé');
    return broadcast();
  });

  app.delete('/branding/logo', admin, async (req) => {
    await saveBranding({ logo: null });
    await rm(logoPath(), { force: true });
    req.log.info({ mod: 'settings', agent: req.user.username }, 'Logo par défaut rétabli');
    return broadcast();
  });

  /** Manifeste PWA servi à la racine du site par le proxy, qui indique le chemin public de l'API (X-Forwarded-Prefix). */
  app.get('/manifest.webmanifest', async (req, reply) =>
    reply
      .type('application/manifest+json')
      .header('Cache-Control', 'no-cache')
      .header('Vary', 'X-Forwarded-Prefix')
      .send(webManifest(await getBranding(), apiPrefix(req.headers['x-forwarded-prefix']))),
  );
}
