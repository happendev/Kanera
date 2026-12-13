# Keep this pinned to the same version as the `postgres` service in docker-compose.yml: pg_dump
# refuses to dump from a server newer than itself, so letting the two drift breaks backups.
FROM postgres:18.7-alpine AS runtime

# This image runs pg_dump, never the PostgreSQL server entrypoint or its privilege helper.
RUN rm -f /usr/local/bin/gosu \
    && apk upgrade --no-cache \
    && apk add --no-cache \
    aws-cli \
    bash \
    coreutils \
    gnupg \
    gzip

COPY docker/db-backup/backup-postgres.sh /usr/local/bin/backup-postgres
RUN chmod 0755 /usr/local/bin/backup-postgres

# Backups need only network access to Postgres and S3 plus a writable temp dir and home (gpg keeps
# its keyring there), so run as the image's unprivileged postgres account rather than root.
USER postgres
ENTRYPOINT []
CMD ["backup-postgres"]
