# W3C EPUBCheck (BSD-3-Clause) for scripts/epubcheck.mjs. Checks every *.epub
# in /data and writes <name>.json next to it. Runs without network access.
FROM eclipse-temurin:21-jdk
ARG EPUBCHECK_VERSION=5.3.0
ADD https://github.com/w3c/epubcheck/releases/download/v${EPUBCHECK_VERSION}/epubcheck-${EPUBCHECK_VERSION}.zip /opt/epubcheck.zip
RUN cd /opt && jar xf epubcheck.zip && mv epubcheck-${EPUBCHECK_VERSION} epubcheck && rm epubcheck.zip
WORKDIR /data
CMD ["sh", "-c", "for f in /data/*.epub; do java -jar /opt/epubcheck/epubcheck.jar \"$f\" --json \"$f.json\" >/dev/null 2>&1; done; ls /data/*.json | wc -l"]
