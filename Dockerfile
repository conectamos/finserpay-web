FROM node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c AS builder
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git cmake g++ make \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch v1.8.3 https://github.com/ggml-org/whisper.cpp.git /src/whisper \
    && test "$(git -C /src/whisper rev-parse HEAD)" = 2eeeba56e9edd762b4b38467bab96c2517163158 \
    && cmake -S /src/whisper -B /src/whisper/build -DCMAKE_BUILD_TYPE=Release \
       -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=ON -DWHISPER_BUILD_TESTS=OFF \
       -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_SERVER=OFF -DWHISPER_CURL=OFF \
    && cmake --build /src/whisper/build --target whisper-cli -j2 \
    && test -x /src/whisper/build/bin/whisper-cli
RUN mkdir /artifacts \
    && cp /src/whisper/build/bin/whisper-cli /artifacts/whisper-cli \
    && curl --fail --silent --show-error --location --retry 2 --proto '=https' --tlsv1.2 \
       'https://huggingface.co/ggerganov/whisper.cpp/resolve/0b364b566045a405be7225ee1e415a073e04da77/ggml-base-q8_0.bin' \
       --output /artifacts/ggml-base-q8_0.bin \
    && echo 'c577b9a86e7e048a0b7eada054f4dd79a56bbfa911fbdacf900ac5b567cbb7d9  /artifacts/ggml-base-q8_0.bin' | sha256sum --check \
    && cp /src/whisper/LICENSE /artifacts/whisper-license.txt
RUN curl --fail --silent --show-error --location --retry 2 --proto '=https' --tlsv1.2 \
       'https://huggingface.co/ggerganov/whisper.cpp/resolve/0b364b566045a405be7225ee1e415a073e04da77/ggml-small-q5_1.bin' \
       --output /artifacts/ggml-small-q5_1.bin \
    && echo 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb  /artifacts/ggml-small-q5_1.bin' | sha256sum --check

FROM node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /artifacts/ /opt/whisper/
RUN node -e "const fs=require('node:fs'),crypto=require('node:crypto'); const h=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); fs.writeFileSync('/opt/whisper/manifest.json',JSON.stringify({cliSha256:h('/opt/whisper/whisper-cli'),ffmpegSha256:h('/usr/bin/ffmpeg'),modelSha256:h('/opt/whisper/ggml-base-q8_0.bin'),qualityModelSha256:h('/opt/whisper/ggml-small-q5_1.bin')}))" \
    && chmod 0555 /opt/whisper /opt/whisper/whisper-cli \
    && chmod 0444 /opt/whisper/manifest.json /opt/whisper/ggml-base-q8_0.bin /opt/whisper/ggml-small-q5_1.bin /opt/whisper/whisper-license.txt \
    && /opt/whisper/whisper-cli --help >/dev/null 2>&1 \
    && /usr/bin/ffmpeg -version >/dev/null \
    && mkdir -p /data /tmp/movil-audio \
    && chown node:node /data /tmp/movil-audio \
    && chmod 0700 /data /tmp/movil-audio
WORKDIR /app
COPY package.json ./
COPY src ./src/
ENV NODE_ENV=production MOVIL_AUDIO_ENABLED=false PORT=8080
USER root
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node","--no-warnings","--input-type=module","-e","if(process.getuid()===0){process.setgroups([]);process.setgid(1000);process.setuid(1000)};const {assertUnprivilegedRuntime}=await import('./src/bootstrap.mjs');await assertUnprivilegedRuntime();const r=await fetch('http://127.0.0.1:'+process.env.PORT+'/health');if(!r.ok)process.exit(1)"]
CMD ["node", "--no-warnings", "src/entrypoint.mjs"]
