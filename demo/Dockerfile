# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
# Image of the simulated switches and the setup of the demo (demo/demo.py). It contains only the dependencies: the
# code comes from the repository, mounted at /linklens (docker-compose.yml), so an updated checkout needs no rebuild.
# /opt/snmpsim-variation holds only the "numeric" variation module (counters): the other modules (sql, redis, ...)
# log errors at startup when they are not configured.
FROM python:3.12-alpine
RUN pip install --no-cache-dir snmpsim==1.1.7 requests==2.32.3 \
 && adduser -D -u 1161 snmpsim \
 && mkdir /data && chown snmpsim /data \
 && mkdir /opt/snmpsim-variation \
 && cp "$(python -c 'import os, snmpsim; print(os.path.dirname(snmpsim.__file__))')/variation/numeric.py" /opt/snmpsim-variation/ \
 && printf '#!/bin/sh\nexec python /linklens/demo/demo.py "$@"\n' > /usr/local/bin/demo \
 && chmod 755 /usr/local/bin/demo
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER snmpsim
EXPOSE 1161/udp
CMD ["python", "/linklens/demo/demo.py", "run"]
