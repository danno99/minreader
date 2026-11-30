FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MINREADER_HOST=0.0.0.0 \
    MINREADER_PORT=7777 \
    MINREADER_CACHE_DIR=/data/cache/books \
    MINREADER_MODELS_DIR=/data/cache/models \
    MINREADER_SETTINGS_PATH=/data/cache/settings.json

WORKDIR /app

# libsndfile1 is required by the Python soundfile package
RUN apt-get update \
    && apt-get install -y --no-install-recommends libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

# Install Python dependencies first so code edits reuse this cached layer
COPY pyproject.toml ./
RUN uv pip install --system --no-cache -r pyproject.toml

COPY main.py parser.py tts.py models.py ./
COPY static ./static

RUN mkdir -p /data/cache/books /data/cache/models /data/cache/voices

EXPOSE 7777

CMD ["python", "main.py"]
