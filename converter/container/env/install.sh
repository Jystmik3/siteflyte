#!/bin/sh
# Creates the converter's conda environment "geo" (used by the Dockerfile).
# With conda-linux-64.lock (env/lock.sh) it installs exactly the packages listed there, by URL and
# checksum, with no solving; it stops if the lock was made from other pins than pins.txt.
# Without a lock it solves pins.txt as before: gdal, pdal and untwine are pinned, their
# dependencies are whatever conda-forge has that day.
set -eu
cd "$(dirname "$0")"
if [ -f conda-linux-64.lock ]; then
  want=$(tr -d '\r' < pins.txt | sha256sum | cut -d' ' -f1)
  have=$(sed -n 's/^# pins-sha256: //p' conda-linux-64.lock)
  if [ "$want" != "$have" ]; then
    echo "conda-linux-64.lock was made from other pins than pins.txt. Refresh it (env/lock.sh) or remove it." >&2
    exit 1
  fi
  conda create -y -q -n geo --file conda-linux-64.lock
else
  echo "No conda-linux-64.lock: solving pins.txt (dependencies not locked)."
  # shellcheck disable=SC2046 # one argument per pin
  mamba create -y -q -n geo -c conda-forge $(tr -d '\r' < pins.txt | grep -v '^#')
fi
mamba clean -afy
