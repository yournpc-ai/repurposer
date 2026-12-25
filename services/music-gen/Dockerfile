FROM python:3.11-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    TORCH_HOME=/app/checkpoints/torch_hub \
    ACESTEP_PROJECT_ROOT=/app \
    ACESTEP_CHECKPOINTS_DIR=/app/checkpoints

RUN apt-get update && apt-get install -y --no-install-recommends \
        git \
        ffmpeg \
        libsndfile1 \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app

# Clone ACE-Step 1.5 runtime (MIT license) and install CUDA 12.8 dependencies.
# Weights are mounted at runtime via named Docker volume `rookie_music_models:/app/checkpoints`.
ARG ACESTEP_REPO=https://github.com/ACE-Step/ACE-Step-1.5.git
RUN git clone --depth 1 "${ACESTEP_REPO}" /app \
    && uv sync --no-dev \
    && uv pip install --python .venv/bin/python fastapi uvicorn[standard] soundfile

COPY server.py /app/rookie_music_server.py

EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD .venv/bin/python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/health', timeout=3)"

CMD [".venv/bin/uvicorn", "rookie_music_server:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1"]
