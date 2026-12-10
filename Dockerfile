FROM python:3.13-slim

RUN useradd --create-home app && mkdir /data && chown app /data
WORKDIR /app
COPY server.py ./
COPY static ./static

USER app
ENV HOST=0.0.0.0 \
    PORT=8000 \
    DATA_DIR=/data \
    AI_BASE_URL=http://host.docker.internal:11434/v1 \
    PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8000
CMD ["python", "server.py"]
