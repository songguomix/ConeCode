#!/bin/sh
set -eu

# Run as root on the account.agibase.dev host from this directory.
APP_DIR=/srv/conecode-teams
DATA_DIR=/var/lib/conecode-teams
ENV_FILE=/etc/conecode/teams.env
SERVICE_USER=conecode-teams
NODE_BIN=${NODE_BIN:-/opt/node-v24.22.1-linux-x64/bin/node}
SRC_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

[ "$(id -u)" = 0 ] || { echo 'run this installer as root' >&2; exit 1; }
[ -x "$NODE_BIN" ] || { echo "Node binary not found: $NODE_BIN" >&2; exit 1; }
[ -f "$ENV_FILE" ] || { echo "Create $ENV_FILE from account.agibase.env.example before deploying" >&2; exit 1; }

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$APP_DIR" "$DATA_DIR"
install -d -m 0755 /etc/conecode /etc/nginx/sites-available /etc/nginx/sites-enabled
install -o root -g root -m 0644 "$SRC_DIR/server.mjs" "$APP_DIR/server.mjs"
rm -rf "$APP_DIR/web"
cp -R "$SRC_DIR/web" "$APP_DIR/web"
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
chmod 0750 "$APP_DIR" "$DATA_DIR"

"$NODE_BIN" --check "$APP_DIR/server.mjs"
install -o root -g root -m 0644 "$SRC_DIR/conecode-teams.service" /etc/systemd/system/conecode-teams.service
install -o root -g root -m 0644 "$SRC_DIR/nginx-account.agibase.dev.conf" /etc/nginx/sites-available/account.agibase.dev
install -o root -g root -m 0644 "$SRC_DIR/nginx-legacy-redirects.conf" /etc/nginx/sites-available/account-legacy-redirects
ln -sfn /etc/nginx/sites-available/account.agibase.dev /etc/nginx/sites-enabled/account.agibase.dev
# The public web entry point is account.agibase.dev. Keep the old hostnames as
# redirects so existing links converge on Account instead of exposing a second
# website or a separate LayerFS console.
rm -f /etc/nginx/sites-enabled/teams-agibase /etc/nginx/sites-enabled/layerfs-memory-cloud
ln -sfn /etc/nginx/sites-available/account-legacy-redirects /etc/nginx/sites-enabled/account-legacy-redirects

test -f /etc/letsencrypt/live/account.agibase.dev/fullchain.pem || {
  echo 'TLS certificate missing at /etc/letsencrypt/live/account.agibase.dev' >&2
  echo 'Issue it with certbot after account.agibase.dev DNS points to this host.' >&2
  exit 1
}

systemctl daemon-reload
systemctl enable --now conecode-teams.service
systemctl restart conecode-teams.service
nginx -t
systemctl reload nginx
curl --fail --silent --show-error --max-time 15 https://account.agibase.dev/api/health
printf '\naccount.agibase.dev deployment complete\n'
