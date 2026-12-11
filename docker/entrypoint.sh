#!/bin/sh
set -eu

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
LISTEN_PORT="${LISTEN_PORT:-80}"

# When started as root (the default for `docker run` and docker compose), make
# sure the data directory belongs to the unprivileged user, then run the rest
# of this script as that user. Nothing in the container keeps running as root.
#
# When the container is started as a non-root user (for example with
# `user: "1000:1000"` in compose or `runAsUser` in Kubernetes), this block is
# skipped and the data directory must already be writable by that user.
if [ "$(id -u)" = "0" ] && [ "$PUID" != "0" ]; then
    mkdir -p "$DATA_DIR"
    if [ -n "$(find "$DATA_DIR" \( ! -user "$PUID" -o ! -group "$PGID" \) -print -quit 2>/dev/null)" ]; then
        echo "Changing ownership of $DATA_DIR to $PUID:$PGID (one-time, for the non-root runtime)..."
        chown -R "$PUID:$PGID" "$DATA_DIR" ||
            echo "WARNING: could not change ownership of everything in $DATA_DIR; the app may fail to write there." >&2
    fi
    exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups -- "$0" "$@"
fi

case "$LISTEN_PORT" in
    '' | *[!0-9]*)
        echo "ERROR: LISTEN_PORT must be a port number, got '$LISTEN_PORT'." >&2
        exit 1
        ;;
esac

unprivileged_port_start="$(cat /proc/sys/net/ipv4/ip_unprivileged_port_start 2>/dev/null || echo 1024)"
if [ "$LISTEN_PORT" -lt "$unprivileged_port_start" ]; then
    echo "ERROR: Nginx runs as an unprivileged user (UID $(id -u)) and cannot listen on port $LISTEN_PORT:" >&2
    echo "       this container only allows unprivileged users to bind ports >= $unprivileged_port_start." >&2
    echo "       Either set LISTEN_PORT to $unprivileged_port_start or higher (and update your port mapping)," >&2
    echo "       or set the sysctl net.ipv4.ip_unprivileged_port_start=0 for the container." >&2
    exit 1
fi

if [ ! -w "$DATA_DIR" ]; then
    echo "WARNING: $DATA_DIR is not writable by UID $(id -u). Fix its ownership, e.g.:" >&2
    echo "         docker run --rm -v <volume>:/data busybox chown -R $(id -u):$(id -g) /data" >&2
fi

# Nginx's PID file, temporary files and generated site config live in /tmp so
# that the root filesystem can be mounted read-only.
mkdir -p /tmp/nginx/conf.d
sed "s/__LISTEN_PORT__/$LISTEN_PORT/" /etc/nginx/templates/default.conf.template >/tmp/nginx/conf.d/default.conf

# Start the Axum backend in the background
echo "Starting Open DroneLog API server on port 3001..."
/app/open-dronelog &

# Start nginx in the foreground
echo "Starting nginx on port $LISTEN_PORT as UID $(id -u)..."
exec nginx -e stderr -g 'daemon off;'
