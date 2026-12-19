FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git ripgrep curl bash \
 && rm -rf /var/lib/apt/lists/*
COPY jcode /usr/local/bin/jcode
COPY jcode-linux-x86_64.bin /usr/local/bin/jcode-linux-x86_64.bin
RUN chmod 755 /usr/local/bin/jcode /usr/local/bin/jcode-linux-x86_64.bin
WORKDIR /workspace
