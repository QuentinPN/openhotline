import type { FastifyReply, FastifyRequest } from 'fastify';

/** Route réservée aux administrateurs ; à placer après `app.auth`, qui relit les droits de l'agent en base. */
export async function adminOnly(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user?.isAdmin) return reply.code(403).send({ error: 'Réservé aux administrateurs' });
}
