FROM python:3.12-slim

WORKDIR /app

RUN pip install --no-cache-dir uv

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --python 3.12 --no-dev

COPY alembic.ini ./
COPY alembic ./alembic
COPY app ./app
COPY scripts ./scripts

EXPOSE 19426

CMD ["uv", "run", "--python", "3.12", "sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 19426"]
