#!/bin/sh
# Creates the converter's conda environment "geo" (used by the Dockerfile) from
# conda-linux-64.lock (env/lock.sh): exactly the packages listed there, by URL and checksum, with
# no solving. It stops if there is no lock, or if the lock was made from other pins than pins.txt.
set -eu
cd "$(dirname "$0")"
if [ ! -f conda-linux-64.lock ]; then
  echo "There is no conda-linux-64.lock. Make it (env/lock.sh)." >&2
  exit 1
fi
want=$(tr -d '\r' < pins.txt | sha256sum | cut -d' ' -f1)
have=$(sed -n 's/^# pins-sha256: //p' conda-linux-64.lock)
if [ "$want" != "$have" ]; then
  echo "conda-linux-64.lock was made from other pins than pins.txt. Refresh it (env/lock.sh)." >&2
  exit 1
fi
conda create -y -q -n geo --file conda-linux-64.lock
mamba clean -afy
