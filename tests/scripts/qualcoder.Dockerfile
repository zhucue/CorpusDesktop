FROM python:3.12-slim-bookworm
ENV QT_QPA_PLATFORM=offscreen PYTHONPATH=/opt/qc/src
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libxkbcommon0 libegl1 libdbus-1-3 libglib2.0-0 libfontconfig1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir PyQt6 PyMuPDF Pillow qtawesome
ADD https://codeload.github.com/ccbogel/QualCoder/tar.gz/refs/tags/4.0 /opt/qc.tar.gz
RUN mkdir /opt/qc && tar -xzf /opt/qc.tar.gz --strip-components=1 -C /opt/qc && rm /opt/qc.tar.gz
RUN apt-get update && apt-get install -y --no-install-recommends libva-drm2 libpulse0 && rm -rf /var/lib/apt/lists/*
WORKDIR /work
ENTRYPOINT ["python", "/work/check_qualcoder.py"]
