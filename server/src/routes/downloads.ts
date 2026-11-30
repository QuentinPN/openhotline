import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';

/** Applis proposées au téléchargement et nom de leur livrable (mêmes noms que scripts/livrables.conf.sh). */
const DOWNLOADS = {
  windows: { file: 'OpenHotline-Setup.exe', type: 'application/vnd.microsoft.portable-executable' },
  android: { file: 'OpenHotline.apk', type: 'application/vnd.android.package-archive' },
};

/**
 * GET /telechargements/windows | android (public : liens de l'écran de connexion). Livrable présent dans
 * DOWNLOADS_DIR (ex. appli à la marque compilée pour cette installation) : servi tel quel ; sinon redirection vers
 * la dernière release publiée.
 */
export async function downloadRoutes(app: FastifyInstance) {
  app.get<{ Params: { app: string } }>('/telechargements/:app', async (req, reply) => {
    if (!Object.hasOwn(DOWNLOADS, req.params.app)) return reply.code(404).send({ error: 'Appli inconnue' });
    const { file, type } = DOWNLOADS[req.params.app as keyof typeof DOWNLOADS];
    const local = path.join(config.downloads.dir, file);
    const st = await stat(local).catch(() => null);
    if (!st?.isFile()) return reply.redirect(`${config.downloads.releasesUrl}/${file}`, 302);
    return reply
      .type(type)
      .header('Content-Disposition', `attachment; filename="${file}"`)
      .header('Content-Length', st.size)
      .header('Cache-Control', 'no-cache')
      .send(createReadStream(local));
  });
}
