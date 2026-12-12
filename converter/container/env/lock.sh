#!/bin/sh
# Writes conda-linux-64.lock: every package of the converter's conda environment, by exact URL
# and checksum, as solved today from pins.txt. Run inside the same base image as the Dockerfile,
# with this folder mounted at /env (README, "The converter image"):
#   docker run --rm --platform linux/amd64 -v "$PWD/converter/container/env:/env" <base image> sh /env/lock.sh
# or run the converter workflow's "refresh lock" job and download the file it uploads.
# Commit the file it writes; the Dockerfile then installs exactly that and nothing newer.
set -eu
cd /env
# The lock remembers which pins it was made from: the Dockerfile refuses a lock older than pins.txt.
pins_sha=$(tr -d '\r' < pins.txt | sha256sum | cut -d' ' -f1)
# shellcheck disable=SC2046 # one argument per pin
mamba create -y -q -n lock -c conda-forge --override-channels $(tr -d '\r' < pins.txt | grep -v '^#')
{
  echo "# The converter's conda environment, from pins.txt (sha256 $pins_sha)."
  echo "# Written by env/lock.sh on $(date -u +%Y-%m-%d); do not edit by hand."
  echo "# pins-sha256: $pins_sha"
  conda list -n lock --explicit --md5
} > conda-linux-64.lock.tmp
mv conda-linux-64.lock.tmp conda-linux-64.lock
python_line=$(conda list -n lock '^python$' | awk '$1 == "python" {print $2}')
echo "Wrote conda-linux-64.lock ($(grep -c '^https://' conda-linux-64.lock) packages, python $python_line)."
