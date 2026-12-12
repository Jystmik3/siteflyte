# SiteFlyte flight converter: PIX4Dmatic exports → the portal's packed web formats (see app/convert.py).
# Built and deployed by GitHub Actions with the converter Worker (converter/worker).
# Base: condaforge/miniforge3 "latest" as of 2026-11-22 (multi-arch index digest from Docker Hub).
FROM condaforge/miniforge3@sha256:006e761a6dcdb6e19e885c54616cad054c960a1191ce92fdf6fbbb9b34e9a279

# Its own environment: installing into base also upgrades conda itself and broke an earlier build.
# The same GDAL and PDAL as QGIS 3.44.9 ships, so local and cloud conversions match.
# untwine builds the web point cloud (COPC) on disk; PDAL's own COPC writer needs every point in
# memory at once, which a large flight does not fit in.
# The versions are in env/pins.txt. env/install.sh installs env/conda-linux-64.lock when there is
# one (every package by URL and checksum, made by env/lock.sh) and otherwise solves the pins.
COPY env/ /tmp/env/
RUN sh /tmp/env/install.sh && rm -rf /tmp/env
ENV PATH=/opt/conda/envs/geo/bin:$PATH \
    GDAL_DATA=/opt/conda/envs/geo/share/gdal \
    PROJ_DATA=/opt/conda/envs/geo/share/proj \
    PYTHONUNBUFFERED=1 \
    SITEFLYTE_IMAGE=1

# Obj2Tiles (a .NET build: needs ICU), the same version as the local conversion tools use.
# Apt versions are not pinned: the base image digest fixes the Ubuntu release and the packages
# already in it, but `apt-get update` reads today's archive, so these three can move to a newer
# security update between builds. Pinning them would break the build as soon as the archive
# drops the old version; the image scan in the converter workflow watches them instead.
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip libicu-dev \
    && rm -rf /var/lib/apt/lists/*
ARG OBJ2TILES_URL=https://github.com/OpenDroneMap/Obj2Tiles/releases/download/v1.9.0/Obj2Tiles-Linux64.zip
# SHA-256 from the GitHub release's asset digest (api.github.com …/releases/tags/v1.9.0).
ARG OBJ2TILES_SHA256=91d9078b24e1fcc96d7d026add082288fde7d96e46e2e73988cc7515eb88c338
RUN curl -fsSL -o /tmp/o2t.zip "$OBJ2TILES_URL" \
    && echo "$OBJ2TILES_SHA256  /tmp/o2t.zip" | sha256sum -c - \
    && unzip -q /tmp/o2t.zip -d /opt/obj2tiles && chmod +x /opt/obj2tiles/Obj2Tiles && rm /tmp/o2t.zip

COPY app/ /app/
# Tests ride along so CI can run the GDAL ones in this image:
#   docker run --rm <image> python -m unittest discover -s /app/tests
COPY tests/ /app/tests/
WORKDIR /app
# Not root (audit E-07): the job runs as "converter", which can write only /work (the job's files)
# and its own home (GDAL, PROJ and .NET caches).
RUN useradd --create-home --uid 10001 converter && mkdir -p /work && chown converter:converter /work
USER converter
# Set outright: Obj2Tiles (.NET) and GDAL keep caches under HOME, whatever the runtime passes.
ENV HOME=/home/converter
EXPOSE 8080
CMD ["python", "/app/server.py"]
