#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
set -eu
umask 077
export RUST_LOG=warn
export GARAGE_CONFIG_FILE=/tmp/garage.toml
if [ ! -s /state/rpc-secret ]; then
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > /state/rpc.tmp
  mv /state/rpc.tmp /state/rpc-secret
fi
cat > "$GARAGE_CONFIG_FILE" <<EOF
metadata_dir = "/state/meta"
data_dir = "/state/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "127.0.0.1:3901"
rpc_public_addr = "127.0.0.1:3901"
rpc_secret = "$(cat /state/rpc-secret)"
[s3_api]
s3_region = "garage"
api_bind_addr = "0.0.0.0:3900"
EOF
garage server &
pid=$!
trap 'kill -TERM "$pid" 2>/dev/null || :; wait "$pid" || :' EXIT
trap 'exit 0' INT TERM
until garage status >/dev/null 2>&1; do kill -0 "$pid"; sleep 1; done

if [ ! -f /state/initialized ]; then
  if garage layout show | grep -qi 'current cluster layout version: 0'; then
    node=$(garage node id -q | cut -d@ -f1)
    garage layout assign -z local -c 1T "$node"
    garage layout apply --version 1
  fi
  garage bucket info pptaken >/dev/null 2>&1 || garage bucket create pptaken
  garage key info pptaken >/dev/null 2>&1 || garage key create pptaken >/dev/null
  garage bucket allow --read --write pptaken --key pptaken >/dev/null
  touch /state/initialized
fi
garage bucket info pptaken >/dev/null
id=$(garage key info --key-id pptaken)
secret=$(garage key info --secret-key pptaken)
printf '{"accessKeyId":"%s","secretAccessKey":"%s"}\n' "$id" "$secret" > /credentials/key.tmp
mv /credentials/key.tmp /credentials/key.json
touch /tmp/ready
wait "$pid"
