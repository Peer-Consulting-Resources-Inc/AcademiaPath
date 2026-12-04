import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/**
 * RFC 9457 Problem Details. `type` is "about:blank" (the HTTP status code is the problem type),
 * so `title` is the standard status phrase. `code` is an application-specific extension member.
 */
export type ProblemDetails = {
  type: 'about:blank';
  title: string;
  status: number;
  detail: string;
  code: string;
  /** AP-P1-CLOSE: on request-schema failures (400 VALIDATION_ERROR); AP-RUBRIC-01: also on 422 INVALID_RUBRIC_LEVELS. */
  errors?: FieldError[];
};

/**
 * AP-P1-CLOSE: one request-schema failure. `field` is a JSON Pointer (RFC 6901) into the request, starting with the
 * part (`/body`, `/querystring`, `/params`, `/headers`); `code` is the schema rule that failed (`required`, `type`,
 * `maxLength`, `additionalProperties`, ...). Never the validator's message or anything the client sent.
 */
export type FieldError = { field: string; code: string };

/** AP-P1-CLOSE: the most field errors one response lists. */
export const MAX_FIELD_ERRORS = 20;

/** The parts of a schema-validator error that are read (Ajv's shape). Everything else, messages included, is dropped. */
type SchemaValidationError = { keyword?: string; instancePath?: string; params?: Record<string, unknown> };

const pointerSegment = (value: string) => `/${value.replaceAll('~', '~0').replaceAll('/', '~1')}`;

/**
 * The client-safe summary of schema failures: at most MAX_FIELD_ERRORS entries of `{ field, code }`. The pointer is
 * built from schema-declared names and array indexes (request schemas declare every property they accept). A missing
 * property is named from the schema; an unknown property is reported on the object that holds it, because its name
 * was chosen by the client.
 */
export function fieldErrorsOf(validation: readonly SchemaValidationError[], part: string | undefined): FieldError[] {
  const base = part ? pointerSegment(part) : '';
  return validation.slice(0, MAX_FIELD_ERRORS).map((error) => {
    const missing = error.keyword === 'required' && typeof error.params?.missingProperty === 'string' ? pointerSegment(error.params.missingProperty) : '';
    return { field: `${base}${error.instancePath ?? ''}${missing}`, code: error.keyword ?? 'invalid' };
  });
}

/**
 * Throw from route handlers (including inside database transactions, which then roll back) to
 * respond with an RFC 9457 problem. `message` is the client-safe `detail`.
 */
export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string,
    /** AP-RUBRIC-01: field-level details for a rule the request schema cannot express (pointers and rule codes only). */
    readonly errors?: FieldError[],
  ) {
    super(detail);
    this.name = 'ApiProblem';
  }
}

export function sendError(reply: FastifyReply, status: number, code: string, detail: string, errors?: FieldError[]): FastifyReply {
  const problem: ProblemDetails = {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    detail,
    code,
    ...(errors ? { errors } : {}),
  };
  return reply.code(status).type(PROBLEM_CONTENT_TYPE).send(problem);
}

const CLIENT_ERROR_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

/** All errors become RFC 9457 problem details. Internal error details are never returned. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ApiProblem) {
      return sendError(reply, error.status, error.code, error.message, error.errors?.slice(0, MAX_FIELD_ERRORS));
    }
    if (error.validation) {
      return sendError(reply, 400, 'VALIDATION_ERROR', 'Request validation failed.', fieldErrorsOf(error.validation, error.validationContext));
    }
    const statusCode = error.statusCode ?? 500;
    if (statusCode === 429) {
      return sendError(reply, 429, 'RATE_LIMITED', 'Too many attempts. Try again later.');
    }
    if (statusCode >= 400 && statusCode < 500) {
      return sendError(reply, statusCode, CLIENT_ERROR_CODES[statusCode] ?? 'REQUEST_ERROR', error.message);
    }
    request.log.error({ err: error }, 'Unhandled request error');
    return sendError(reply, 500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  });

  app.setNotFoundHandler((_request, reply) => sendError(reply, 404, 'NOT_FOUND', 'Route not found.'));
}
