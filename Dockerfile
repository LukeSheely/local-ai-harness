FROM python:3.13-slim

# Node (npx) and uv (uvx) so MCP servers published as npm or Python packages can run in the container.
COPY --from=node:22-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

COPY requirements.txt /tmp/
RUN pip install --no-cache-dir -r /tmp/requirements.txt \
 && useradd --create-home app && mkdir /data && chown app /data
WORKDIR /app
COPY *.py ./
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
