FROM ghcr.io/getsentry/symbolicator:26.11.0
COPY --chmod=0644 config.yml /etc/symbolicator/config.yml
EXPOSE 3021
ENTRYPOINT ["/bin/symbolicator", "run", "-c", "/etc/symbolicator/config.yml"]
