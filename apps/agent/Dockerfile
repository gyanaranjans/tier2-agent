# The Cloudflare Sandbox base image. Its tag must match the @cloudflare/sandbox
# version in package.json; they are versioned together.
FROM docker.io/cloudflare/sandbox:0.12.14

# Common tools agents reach for. Add your own here; the agent can also
# `sudo apt-get install` at runtime, but anything baked in is instant.
RUN apt-get update \
  && apt-get install -y --no-install-recommends jq ripgrep python3 python3-pip ffmpeg gh \
  && rm -rf /var/lib/apt/lists/*
