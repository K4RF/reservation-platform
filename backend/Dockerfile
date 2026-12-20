FROM eclipse-temurin:21-jdk-noble@sha256:a14f6874e06bff96fbb3eba067a30fdb3581cf6ec59e1666b0e32b8635242138 AS build
WORKDIR /build
COPY gradlew build.gradle settings.gradle ./
COPY gradle/wrapper/ gradle/wrapper/
COPY src/main/ src/main/
# Run the checked-in wrapper; reject a missing/ambiguous Boot JAR and never copy a plain JAR.
RUN --mount=type=cache,target=/root/.gradle,sharing=locked \
    chmod +x gradlew && ./gradlew --no-daemon bootJar \
    && mkdir /out \
    && set -- $(find build/libs -maxdepth 1 -type f -name '*.jar' ! -name '*-plain.jar') \
    && test "$#" = 1 && cp "$1" /out/app.jar

FROM eclipse-temurin:21-jre-noble@sha256:db4cf61361c5cea7f09b6bbfecfc909f5be488e00f8fb03a17c4426df1e05a25
ARG REVISION
LABEL org.opencontainers.image.source="https://github.com/K4RF/reservation-platform" \
    org.opencontainers.image.revision="$REVISION"
# Patch the runtime base's shadow packages flagged in the #424 image scan.
RUN apt-get update \
    && apt-get install -y --no-install-recommends login=1:4.13+dfsg1-4ubuntu3.4 passwd=1:4.13+dfsg1-4ubuntu3.4 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 reservation \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin reservation \
    && install -d -o 10001 -g 10001 -m 0750 /var/lib/reservation/media
WORKDIR /app
COPY --from=build /out/app.jar /app/app.jar
ENV SPRING_PROFILES_ACTIVE=production \
    MEDIA_STORAGE_ROOT=/var/lib/reservation/media
USER 10001:10001
EXPOSE 8080
# A bounded public read verifies the HTTP listener and DB, without enabling Actuator.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD curl --fail --silent --output /dev/null --max-time 4 'http://127.0.0.1:8080/api/v1/accommodations?page=0&size=1' || exit 1
ENTRYPOINT ["java", "-Xms256m", "-Xmx512m", "-jar", "/app/app.jar"]
