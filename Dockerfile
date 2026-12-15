FROM node:22-slim AS web-builder

WORKDIR /mobile
COPY mobile/package*.json ./
RUN npm ci
COPY mobile ./
RUN npx expo export --platform web --output-dir /web-dist

FROM python:3.12-slim

WORKDIR /app

# OpenCV headless and Pillow runtime libraries
RUN apt-get update && apt-get install -y --no-install-recommends \
    libglib2.0-0 \
    libgl1 \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 user

COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
COPY --from=web-builder /web-dist ./web

ARG REC_MODEL=w600k_mbf.onnx
ENV REC_MODEL=${REC_MODEL}

RUN mkdir -p /app/data/models /app/data/thumbs \
    && python -c "import os; from pathlib import Path; from app.face_engine import FaceEngine; FaceEngine(Path('/app/data/models'), rec_model=os.environ['REC_MODEL']).ensure_models()" \
    && chown -R user:user /app

USER user

ENV HOME=/home/user
ENV DATA_DIR=/app/data
ENV WEB_DIR=/app/web
ENV ALLOW_LOCAL_FOLDERS=false
ENV MAX_SCAN_CONCURRENCY=6
ENV MAX_CPU_CONCURRENCY=1
ENV ORT_INTRA_THREADS=1
ENV DET_SIZE=320
ENV EAGER_THUMBNAILS=false
ENV PORT=10000

EXPOSE 10000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000} --proxy-headers --forwarded-allow-ips=*"]
