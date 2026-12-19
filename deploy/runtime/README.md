# Aether Jcode runtime image

This image is the container filesystem used by Aether's production ACP
isolation driver. It contains the Linux Jcode launcher and its sibling binary
plus basic shell, git, curl and ripgrep tooling. It contains no provider
credentials; Aether passes a selected allowlist of environment variables and
mounts each workspace and per-runtime `JCODE_HOME` separately.

Build with a Linux Jcode installation (both files are required because the
`jcode` launcher resolves `jcode-linux-x86_64.bin` relative to itself):

```bash
rm -rf /tmp/aether-runtime-image && mkdir -p /tmp/aether-runtime-image
cp deploy/runtime/Dockerfile /tmp/aether-runtime-image/Dockerfile
cp /usr/local/bin/jcode /usr/local/bin/jcode-linux-x86_64.bin /tmp/aether-runtime-image/
cd /tmp/aether-runtime-image
DOCKER_BUILDKIT=1 docker build -t aether-jcode-runtime:latest .
```

The runtime driver starts each container with `--read-only`, `--cap-drop ALL`,
`--security-opt no-new-privileges`, memory/CPU/PID limits, a non-root `--user`
matching the service account and `--network none` by default. Set
`AETHER_ACP_CONTAINER_NETWORK=bridge` only when the configured model provider
requires direct outbound API access.

Live Docker verification has been performed on Ubuntu 24.04 with Node 24.18:
the image initializes Jcode ACP inside the restricted container and the
`opencode-go` provider credential is visible through the runtime env allowlist.
