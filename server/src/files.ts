import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

/**
 * Fichiers envoyés tels quels dans le corps de la requête (annonce audio, logo) : `req.body` est un Buffer.
 * Le parseur ne vaut que pour le plugin où il est déclaré ; au-delà de `bodyLimit` octets, Fastify répond 413.
 */
export function acceptRawBody(app: FastifyInstance, contentTypes: RegExp, bodyLimit: number) {
  app.addContentTypeParser(contentTypes, { parseAs: 'buffer', bodyLimit }, (_req, body, done) => done(null, body));
}

/**
 * Remplace `dest` sans jamais exposer de fichier partiel : `produce` écrit un fichier temporaire du même dossier
 * (même extension, pour les outils qui en déduisent le format), renommé ensuite en une fois. Échec : rien n'est remplacé.
 */
export async function replaceFile(dest: string, produce: (tmp: string) => Promise<unknown>) {
  const dir = path.dirname(dest);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${randomBytes(6).toString('hex')}-${path.basename(dest)}`);
  try {
    await produce(tmp);
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
