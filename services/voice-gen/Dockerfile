FROM python:3.11-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    HF_HOME=/cache/hf \
    MODELSCOPE_CACHE=/cache/ms

RUN apt-get update && apt-get install -y --no-install-recommends \
        ffmpeg \
        sox \
        libsox-fmt-all \
        libsndfile1 \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app

RUN uv venv /app/.venv --python 3.11 \
    && uv pip install --python /app/.venv/bin/python -U torch torchvision torchaudio \
    && uv pip install --python /app/.venv/bin/python -U qwen-tts modelscope fastapi uvicorn[standard] soundfile \
    && uv pip install --python /app/.venv/bin/python --no-deps -U qwen-asr \
    && uv pip install --python /app/.venv/bin/python nagisa || true

COPY server.py /app/rookie_voice_server.py

EXPOSE 8002

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD /app/.venv/bin/python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8002/health', timeout=3)"

CMD ["/app/.venv/bin/uvicorn", "rookie_voice_server:app", "--host", "0.0.0.0", "--port", "8002", "--workers", "1"]
