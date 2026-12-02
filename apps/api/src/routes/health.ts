import type { FastifyPluginAsync } from 'fastify';

// Must stay in sync with HealthResponse in packages/contract/openapi.yaml.
const healthResponseSchema = {
  type: 'object',
  required: ['status', 'service', 'timestamp'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['ok'] },
    service: { type: 'string' },
    timestamp: { type: 'string', format: 'date-time' },
  },
} as const;

// Must stay in sync with ReadinessResponse in packages/contract/openapi.yaml.
const readinessResponseSchema = {
  type: 'object',
  required: ['status', 'service', 'buildSha', 'checks', 'timestamp'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['ready', 'unavailable'] },
    service: { type: 'string' },
    buildSha: { type: ['string', 'null'] },
    checks: {
      type: 'object',
      required: ['database'],
      additionalProperties: false,
      properties: { database: { type: 'string', enum: ['ok', 'unavailable'] } },
    },
    timestamp: { type: 'string', format: 'date-time' },
  },
} as const;

export type HealthRouteOptions = {
  /** AP-OPS-04: the cached, time-limited database check (see http/readiness.ts). */
  databaseReady: () => Promise<boolean>;
  /** The commit the API image was built from, or null. */
  buildSha: string | null;
};

export const healthRoutes: FastifyPluginAsync<HealthRouteOptions> = async (app, { databaseReady, buildSha }) => {
  /** Liveness: the process answers. Never touches the database, so a database outage does not restart instances. */
  app.get(
    '/health',
    { schema: { response: { 200: healthResponseSchema } } },
    async () => ({
      status: 'ok' as const,
      service: 'academiapath-api',
      timestamp: new Date().toISOString(),
    }),
  );

  /**
   * AP-OPS-04 readiness: whether this instance can serve database-backed requests, and which build it runs. 503 when
   * the database check fails or times out; never any detail of why (that is logged on the server).
   */
  app.get('/ready', { schema: { response: { 200: readinessResponseSchema, 503: readinessResponseSchema } } }, async (_request, reply) => {
    const database = (await databaseReady()) ? ('ok' as const) : ('unavailable' as const);
    return reply
      .code(database === 'ok' ? 200 : 503)
      .header('cache-control', 'no-store')
      .send({
        status: database === 'ok' ? ('ready' as const) : ('unavailable' as const),
        service: 'academiapath-api',
        buildSha,
        checks: { database },
        timestamp: new Date().toISOString(),
      });
  });
};
