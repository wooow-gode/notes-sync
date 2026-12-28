FROM alpine:3.20
RUN apk add --no-cache python3 curl ca-certificates \
 && curl -sSL -o /tmp/mihomo.gz https://github.com/MetaCubeX/mihomo/releases/download/v1.19.36/mihomo-linux-amd64-v1.19.36.gz \
 && gzip -dc /tmp/mihomo.gz > /usr/local/bin/mihomo \
 && chmod +x /usr/local/bin/mihomo \
 && rm /tmp/mihomo.gz
WORKDIR /app
COPY gen_config.py ./
ENV PORT=7860
EXPOSE 7860
CMD ["sh", "-c", "python3 gen_config.py && exec mihomo -f /app/config.yaml"]
