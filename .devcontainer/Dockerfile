FROM node:22-bookworm

ARG PNPM_VERSION=9.15.0

ENV COREPACK_HOME=/opt/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/home/node/.local/share/pnpm \
    PATH="/home/node/.local/share/pnpm:/usr/local/bin:${PATH}"

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    postgresql-client \
    git \
    bash-completion \
    ca-certificates \
    curl \
    jq \
    make \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable \
  && mkdir -p /opt/corepack \
  && corepack prepare "pnpm@${PNPM_VERSION}" --activate \
  && npm install -g @nestjs/cli \
  && chown -R node:node /opt/corepack

USER node
WORKDIR /workspace
