# --- Frontend build stage ---
FROM node:22-alpine AS frontend-build

WORKDIR /frontend

RUN corepack enable && corepack prepare pnpm@10 --activate

COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY frontend ./
RUN pnpm run build

# --- Backend runtime stage ---
FROM python:3.12-slim

WORKDIR /app

RUN pip install --no-cache-dir uv

COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --python 3.12 --no-dev

COPY backend/alembic.ini ./
COPY backend/alembic ./alembic
COPY backend/app ./app
COPY backend/scripts ./scripts
COPY --from=frontend-build /frontend/dist ./static

EXPOSE 19426

CMD ["uv", "run", "--python", "3.12", "sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 19426"]
