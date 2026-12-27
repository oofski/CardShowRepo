# Makes and restores backups, and gives the app its password. pg_dump has to be at least as new as the server.
FROM rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134 AS rclone
FROM postgres:17.12@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/
COPY --from=rclone /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY *.sh *.sql /backup/
WORKDIR /backup
USER postgres
CMD ["./backup.sh"]
