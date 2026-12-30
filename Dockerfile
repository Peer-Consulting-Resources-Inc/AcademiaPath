# syntax=docker/dockerfile:1
# AcademiaPath images for Google Cloud Run. One Dockerfile, three targets:
#   --target api      Fastify API (apps/api), production dependencies only, with the PDF reader (Python)
#   --target migrate  Drizzle migrations, run as a Cloud Run job before each API deploy
#   --target web      Next.js web app (apps/web); API_ORIGIN is fixed at build time by Next.js rewrites
# No secrets are baked into any image: DATABASE_URL and the rest arrive at runtime from Secret Manager.

ARG NODE_IMAGE=node:22-bookworm-slim
# AP-REBUILD-01B: the API runs a Python program to read module PDFs. The full image has the compilers for Tesseract; the
# slim one, on the same Debian as the Node.js image, is what the API runs on.
ARG PYTHON_BUILD_IMAGE=python:3.11-bookworm
ARG PYTHON_IMAGE=python:3.11-slim-bookworm

FROM ${NODE_IMAGE} AS node

FROM node AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

# ---- Full install and build of every workspace ----
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
# Where the Next.js proxy forwards /api/*: the API's Cloud Run URL.
ARG API_ORIGIN=http://127.0.0.1:4000
ENV API_ORIGIN=${API_ORIGIN}
RUN pnpm build

# ---- Production dependencies of the API only ----
FROM base AS api-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --prod --filter @academiapath/api

# ---- PDF reader: pinned Python libraries, Tesseract (built from source) and its language data, checked by SHA-256 ----
FROM ${PYTHON_BUILD_IMAGE} AS pdf-reader
COPY apps/api/pdf-reader/ /src/
RUN PYTHON=python3.11 bash /src/install.sh /opt/pdf-reader

# ---- API runtime: Python with the Node.js program, and the same unprivileged user as the Node.js image ----
FROM ${PYTHON_IMAGE} AS api
RUN groupadd --gid 1000 node && useradd --uid 1000 --gid node --shell /bin/sh --create-home node
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=pdf-reader /opt/pdf-reader /opt/pdf-reader
ENV NODE_ENV=production API_HOST=0.0.0.0 PDF_READER_DIR=/opt/pdf-reader PDF_READER_PYTHON=/usr/local/bin/python3.11
WORKDIR /repo
COPY --from=api-deps /repo/node_modules ./node_modules
COPY --from=api-deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY apps/api/package.json ./apps/api/
COPY apps/api/pdf-reader/read_pdf.py ./apps/api/pdf-reader/
WORKDIR /repo/apps/api
USER node
# AP-OPS-04: the commit this image was built from (deploy.yml passes github.sha), reported by /api/v1/ready and logged
# at startup. It is part of the image, so `gcloud run deploy --set-env-vars` (which replaces the service's own
# variables) leaves it in place. Last, so it never invalidates the cached layers above.
ARG APP_BUILD_SHA=
ENV APP_BUILD_SHA=${APP_BUILD_SHA}
# Cloud Run sets PORT; server.ts reads API_PORT, then PORT.
CMD ["node", "dist/server.js"]

# ---- Migrations (drizzle-kit is a dev dependency, so this reuses the build stage) ----
FROM build AS migrate
WORKDIR /repo/apps/api
USER node
CMD ["pnpm", "run", "db:migrate"]

# ---- Web runtime ----
FROM build AS web
ENV NODE_ENV=production
WORKDIR /repo/apps/web
USER node
EXPOSE 3000
CMD ["pnpm", "run", "start"]
