import type { FastifyPluginAsync } from 'fastify';
import { getAuth } from '../auth/hooks.js';
import { meResponseSchema } from './schemas.js';

/** The signed-in person, and the institution's time zone every page shows its times in (AP-REBUILD-01 C1). */
export const meRoutes: FastifyPluginAsync<{ timeZone: string }> = async (app, { timeZone }) => {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    return payload;
  });

  app.get(
    '/me',
    { preHandler: app.requireAuth, schema: { response: { 200: meResponseSchema } } },
    async (request) => ({ user: getAuth(request).user, timeZone }),
  );
};
