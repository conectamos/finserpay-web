# Docker Official Images mirror avoids Docker Hub's shared-builder pull limits.
FROM public.ecr.aws/docker/library/node:24-bookworm-slim AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS auco-pki
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv ca-certificates \
  && python3 -m venv /opt/auco \
  && /opt/auco/bin/python -m pip install --no-cache-dir --only-binary=:all: \
    pyHanko==0.38.2 pyhanko-certvalidator==0.33.1 asn1crypto==1.5.1
COPY scripts/auco-pki.py ./scripts/
COPY tests/auco-production-pki.py ./tests/
RUN /opt/auco/bin/python -I -B /app/tests/auco-production-pki.py

FROM base AS prisma-deps
RUN npm init -y \
  && npm install prisma@7.7.0 dotenv@17.2.3 pg@8.20.0 --omit=dev --ignore-scripts --package-lock=false

FROM base AS builder
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/railway?schema=public
ENV SESSION_SECRET=build-only-session-secret
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
RUN node scripts/build-firmaseguro-portal-probe.mjs
RUN node scripts/movil-ai-mfin/build-official-validator.mjs
RUN node scripts/movil-ai-mfin/build-finser-individual-quote-artifact.mjs --source-root /app --output /app/scripts/movil-ai-mfin/official-individual-quote.cjs
RUN node scripts/movil-ai-mfin/build-holder-record-review.mjs
RUN node scripts/movil-ai-mfin/build-delivery-status-c02-pin.mjs
RUN node scripts/movil-ai-mfin/build-origination-documents.mjs

FROM public.ecr.aws/docker/library/node:24-bookworm-slim AS runner
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=deps /app/node_modules/playwright ./node_modules/playwright
COPY --from=deps /app/node_modules/playwright-core ./node_modules/playwright-core
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 tesseract-ocr tesseract-ocr-spa \
  && node node_modules/playwright/cli.js install --with-deps --only-shell chromium \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV HOME=/home/node

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/package-lock.json ./package-lock.json
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder \
  /app/scripts/movil-ai-mfin/official-credit-client-validation.cjs \
  /app/scripts/movil-ai-mfin/official-individual-quote.cjs \
  /app/scripts/movil-ai-mfin/holder-record-review.cjs \
  /app/scripts/movil-ai-mfin/delivery-status-c02-pin.cjs \
  /app/scripts/movil-ai-mfin/provision-principal.mjs \
  /app/scripts/movil-ai-mfin/install-schema.mjs \
  /app/scripts/movil-ai-mfin/database-ca.mjs \
  /app/scripts/movil-ai-mfin/collections-resident-boundary.mjs \
  /app/scripts/movil-ai-mfin/register-principal-on-install.mjs \
  /app/scripts/movil-ai-mfin/install-preexisting-reuse-schema.mjs \
  /app/scripts/movil-ai-mfin/install-consent-archive-schema.mjs \
  /app/scripts/movil-ai-mfin/activate-consent-archive.mjs \
  /app/scripts/movil-ai-mfin/install-holder-data-intake.mjs \
  /app/scripts/movil-ai-mfin/install-holder-imei-status.mjs \
  /app/scripts/movil-ai-mfin/install-delivery-status.mjs \
  /app/scripts/movil-ai-mfin/install-multi-finance-origination.mjs \
  /app/scripts/movil-ai-mfin/install-collections-shadow.mjs \
  /app/scripts/movil-ai-mfin/install-collections-live.mjs \
  /app/scripts/movil-ai-mfin/sara-payoff-read.mjs \
  /app/scripts/movil-ai-mfin/sara-receipt-limit.mjs \
  /app/scripts/movil-ai-mfin/sara-additional-whatsapp.mjs \
  /app/scripts/movil-ai-mfin/sara-resume-ai.mjs \
  /app/scripts/movil-ai-mfin/sara-public-info.mjs \
  /app/scripts/movil-ai-mfin/sara-device-state.mjs \
  /app/scripts/movil-ai-mfin/sara-natural-language.mjs \
  /app/scripts/movil-ai-mfin/sara-question-topics.mjs \
  /app/scripts/movil-ai-mfin/sara-daily-learning.mjs \
  /app/scripts/movil-ai-mfin/sara-commercial-routing.mjs \
  /app/scripts/movil-ai-mfin/sara-inbound-recovery.mjs \
  /app/scripts/movil-ai-mfin/sara-observe-performance.mjs \
  /app/scripts/movil-ai-mfin/sara-planner-estimates.mjs \
  /app/scripts/movil-ai-mfin/sara-natural-conversation.mjs \
  /app/scripts/movil-ai-mfin/sara-birthyear-auth.mjs \
  /app/scripts/movil-ai-mfin/sara-menu-principal-memory.mjs \
  /app/scripts/movil-ai-mfin/sara-verification-followup.mjs \
  /app/scripts/movil-ai-mfin/sara-read-logout.mjs \
  /app/scripts/movil-ai-mfin/sara-lookup-indexes.mjs \
  /app/scripts/movil-ai-mfin/sara-identity-lookup.mjs \
  /app/scripts/movil-ai-mfin/sara-payoff-context.mjs \
  /app/scripts/movil-ai-mfin/sara-dapta-context.mjs \
  /app/scripts/movil-ai-mfin/sara-dapta-dialogue.mjs \
  /app/scripts/movil-ai-mfin/sara-dapta-context-health.mjs \
  /app/scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs \
  /app/scripts/movil-ai-mfin/sara-payment-proof-context.mjs \
  /app/scripts/movil-ai-mfin/sara-hypothetical-payment.mjs \
  /app/scripts/movil-ai-mfin/sara-resume-context.mjs \
  /app/scripts/movil-ai-mfin/sara-image-handoff.mjs \
  /app/scripts/movil-ai-mfin/sara-image-handoff-queue.mjs \
  /app/scripts/movil-ai-mfin/sara-credit-read-planner.mjs \
  /app/scripts/movil-ai-mfin/sara-extension-request-language.mjs \
  /app/scripts/movil-ai-mfin/sara-identity-continuity.mjs \
  /app/scripts/movil-ai-mfin/sara-financing-context.mjs \
  /app/scripts/movil-ai-mfin/sara-terminal-credit-denial.mjs \
  /app/scripts/movil-ai-mfin/sara-birthyear-turn-continuity.mjs \
  /app/scripts/movil-ai-mfin/sara-birthyear-same-second.mjs \
  /app/scripts/movil-ai-mfin/sara-extension-conversation-context.mjs \
  /app/scripts/movil-ai-mfin/sara-enrolled-credit-eligibility.mjs \
  /app/scripts/movil-ai-mfin/sara-persisted-credit-recognition.mjs \
  /app/scripts/movil-ai-mfin/sara-pay-installment.mjs \
  /app/scripts/movil-ai-mfin/sara-dapta-first-bridge.mjs \
  /app/scripts/movil-ai-mfin/sara-historical-session-extension.mjs \
  /app/scripts/movil-ai-mfin/sara-payment-link-context.mjs \
  /app/scripts/movil-ai-mfin/sara-document-context.mjs \
  /app/scripts/movil-ai-mfin/sara-economic-model.mjs \
  /app/scripts/movil-ai-mfin/dapta-provider-probe.mjs \
  /app/scripts/movil-ai-mfin/voice-collections-install.mjs \
  /app/scripts/movil-ai-mfin/voice-collections.sql \
  /app/scripts/movil-ai-mfin/voice-owner-retry.mjs \
  /app/scripts/movil-ai-mfin/verify-audio-transcriber.mjs \
  /app/scripts/movil-ai-mfin/audio-transcriber-probe.wav \
  /app/scripts/movil-ai-mfin/audio-transcriber-quality-probe.wav \
  /app/scripts/movil-ai-mfin/settlement-historical-hold.mjs \
  /app/scripts/movil-ai-mfin/origination-documents.json \
  /app/scripts/movil-ai-mfin/register-origination-scope.mjs \
  /app/scripts/movil-ai-mfin/install-flow-fixture.mjs \
  /app/scripts/movil-ai-mfin/fixture-flow-config.mjs \
  /app/scripts/movil-ai-mfin/review-holder-record.mjs \
  /app/scripts/movil-ai-mfin/provision-database-logins.mjs \
  /app/scripts/movil-ai-mfin/callback-poll-schema.sql \
  /app/scripts/movil-ai-mfin/capture-dispatch-schema.sql \
  /app/scripts/movil-ai-mfin/capture-schema.sql \
  /app/scripts/movil-ai-mfin/consent-archive-schema.sql \
  /app/scripts/movil-ai-mfin/continuation-institutional-schema.sql \
  /app/scripts/movil-ai-mfin/continuation-principal-guard.sql \
  /app/scripts/movil-ai-mfin/continuation-schema.sql \
  /app/scripts/movil-ai-mfin/holder-data-intake-schema.sql \
  /app/scripts/movil-ai-mfin/holder-imei-status.sql \
  /app/scripts/movil-ai-mfin/delivery-status-c02-context.sql \
  /app/scripts/movil-ai-mfin/delivery-status-read-boundary.sql \
  /app/scripts/movil-ai-mfin/institutional-binding-schema.sql \
  /app/scripts/movil-ai-mfin/institutional-installation-schema.sql \
  /app/scripts/movil-ai-mfin/institutional-principal-issuer-schema.sql \
  /app/scripts/movil-ai-mfin/institutional-principal-schema.sql \
  /app/scripts/movil-ai-mfin/multi-finance-origination-schema.sql \
  /app/scripts/movil-ai-mfin/preexisting-institutional-schema.sql \
  /app/scripts/movil-ai-mfin/preexisting-quote-provider-schema.sql \
  /app/scripts/movil-ai-mfin/preexisting-reuse-consent-schema.sql \
  /app/scripts/movil-ai-mfin/preinquiry-consent-schema.sql \
  ./scripts/movil-ai-mfin/
COPY --from=builder \
  /app/sql/finser-flow-fixture.sql \
  /app/sql/finser-flow-fixture-scoped.sql \
  ./sql/
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=prisma-deps /app/node_modules/ ./node_modules/
COPY --from=builder /app/.next/static ./.next/static
COPY --from=auco-pki /opt/auco /opt/auco
COPY --from=deps /app/node_modules/pdfjs-dist ./node_modules/pdfjs-dist
COPY --from=deps /app/node_modules/@napi-rs ./node_modules/@napi-rs
# Exercise the same native OCR and receipt parser against a fictional receipt
# using the production Linux runtime before the image can be released.
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/payment-proof.ts ./lib/integraciones/movil-ai/collections-live/payment-proof.ts
COPY --from=builder /app/tests/sara-payment-proof-ocr-smoke.mjs ./tests/sara-payment-proof-ocr-smoke.mjs
COPY --from=builder /app/tests/fixtures/sara-payment-proof-synthetic.png ./tests/fixtures/sara-payment-proof-synthetic.png
COPY --from=builder /app/tests/fixtures/sara-payment-proof-mobile-synthetic.png ./tests/fixtures/sara-payment-proof-mobile-synthetic.png
RUN node --experimental-strip-types ./tests/sara-payment-proof-ocr-smoke.mjs
COPY --from=builder /app/scripts/auco-pki.py /app/scripts/auco-visible.mjs ./scripts/
RUN /opt/auco/bin/python -I -B -c "import runpy; runpy.run_path('/app/scripts/auco-pki.py')" \
  && node -e "require('@napi-rs/canvas').createCanvas(1, 1); import('./scripts/auco-visible.mjs')"
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/app/generated/prisma ./app/generated/prisma
COPY --from=builder \
  /app/scripts/railway-cron.mjs \
  /app/scripts/setup-datacredito.sql \
  /app/scripts/ensure-iphone-identity-evidence-column.mjs \
  /app/scripts/ensure-datacredito-schema.mjs \
  /app/scripts/ensure-datacredito-percentage-authorization-schema.mjs \
  /app/scripts/ensure-datacredito-early-requery-schema.mjs \
  /app/scripts/ensure-credit-amortization-schema.mjs \
  /app/scripts/ensure-credit-principal-payment-schema.mjs \
  /app/scripts/credit-principal-payment-schema.mjs \
  /app/scripts/ensure-solicitudes-schema.mjs \
  /app/scripts/solicitud-withdrawal-schema.mjs \
  /app/scripts/ensure-paid-credit-case-authorization-schema.mjs \
  /app/scripts/setup-paid-credit-case-authorization.sql \
  /app/scripts/ensure-manual-sale-authorization-schema.mjs \
  /app/scripts/setup-manual-sale-authorization.sql \
  /app/scripts/ensure-solicitudes-export-schema.mjs \
  /app/scripts/ensure-iphone-enrollment-schema.mjs \
  /app/scripts/ensure-credit-device-replacement-schema.mjs \
  /app/scripts/ensure-credit-device-replacement-remission-schema.mjs \
  /app/scripts/ensure-credit-warranty-schema.mjs \
  /app/scripts/setup-credit-warranty.sql \
  /app/scripts/repair-credit-device-replacement-20260918.mjs \
  /app/scripts/mass-first-payment-correction-core.mjs \
  /app/scripts/correct-historic-mass-credit-first-payments-20260925.mjs \
  /app/scripts/ensure-aliado-redescuento-schema.mjs \
  /app/scripts/ensure-ally-payments-schema.mjs \
  /app/scripts/ensure-ally-contact-schema.mjs \
  /app/scripts/ally-contact-schema.mjs \
  /app/scripts/ensure-admin-session-schema.mjs \
  /app/scripts/admin-session-schema.mjs \
  /app/scripts/ensure-ally-settlement-delivery-schema.mjs \
  /app/scripts/ally-settlement-delivery-schema.mjs \
  /app/scripts/credit-abono-ally-attribution-schema.mjs \
  /app/scripts/credit-ally-payment-exclusion-schema.mjs \
  /app/scripts/ally-payment-central-collection-adjustment-schema.mjs \
  /app/scripts/setup-cut-collection.sql \
  /app/scripts/ensure-cut-collection-schema.mjs \
  /app/scripts/setup-atencion.sql \
  /app/scripts/setup-atencion-push.sql \
  /app/scripts/ensure-atencion-schema.mjs \
  /app/scripts/credit-reminder-opt-out-schema.mjs \
  /app/scripts/ensure-credit-reminder-opt-out-schema.mjs \
  /app/scripts/atencion-payment-receipt-schema.mjs \
  /app/scripts/ensure-atencion-payment-receipt-schema.mjs \
  /app/scripts/payment-applied-receipt-schema.mjs \
  /app/scripts/ensure-payment-applied-receipt-schema.mjs \
  /app/scripts/whatsapp-meta-rate-limit-schema.mjs \
  /app/scripts/ensure-whatsapp-meta-rate-limit-schema.mjs \
  /app/scripts/diana-extension-request-schema.mjs \
  /app/scripts/ensure-diana-extension-request-schema.mjs \
  /app/scripts/setup-whatsapp-automation-meta.sql \
  /app/scripts/whatsapp-automation-meta-schema.mjs \
  /app/scripts/ensure-whatsapp-automation-meta-schema.mjs \
  /app/scripts/setup-credit-holder-authorization.sql \
  /app/scripts/ensure-credit-holder-authorization-schema.mjs \
  /app/scripts/railway-predeploy.mjs \
  /app/scripts/install-vendedor-chat.mjs \
  /app/scripts/setup-vendedor-chat.sql \
  /app/scripts/setup-vendedor-chat-desistir.sql \
  /app/scripts/setup-movil-collections-shadow.sql \
  /app/scripts/setup-movil-collections-live.sql \
  /app/scripts/setup-movil-collections-identity-read.sql \
  /app/scripts/setup-sara-additional-whatsapp.sql \
  /app/scripts/verify-fianza-registry-release.mjs \
  /app/scripts/verify-auco-admin-review-release.mjs \
  /app/scripts/verify-cartera-performance-release.mjs \
  /app/scripts/setup-auco-webhook.sql \
  /app/scripts/setup-auco-factory.sql \
  /app/scripts/setup-auco-reissue.sql \
  /app/scripts/setup-auco-call.sql \
  /app/scripts/ensure-auco-factory.mjs \
  /app/scripts/ensure-approval-operations-schema.mjs \
  /app/scripts/analyst-mora-schema.mjs \
  /app/scripts/ensure-analyst-mora-schema.mjs \
  /app/scripts/mora-exception-requests-schema.mjs \
  /app/scripts/mora-extension-compliance-schema.mjs \
  /app/scripts/ensure-mora-exception-requests-schema.mjs \
  /app/scripts/ensure-firmaseguro-draft-dispatch-schema.mjs \
  /app/scripts/ensure-document-blacklist-schema.mjs \
  /app/scripts/document-blacklist-schema.mjs \
  /app/scripts/collection-message-pause-schema.mjs \
  /app/scripts/ensure-collection-message-pause-schema.mjs \
  /app/scripts/ensure-credit-approval-schema.mjs \
  /app/scripts/credit-approval-schema.mjs \
  /app/scripts/ensure-approval-access-schema.mjs \
  /app/scripts/approval-access-schema.mjs \
  /app/scripts/ensure-approval-analyst-account-audit-schema.mjs \
  /app/scripts/approval-analyst-account-audit-schema.mjs \
  /app/scripts/ensure-approval-evidence-schema.mjs \
  /app/scripts/approval-evidence-schema.mjs \
  /app/scripts/ensure-credit-approval-reissue-schema.mjs \
  /app/scripts/credit-approval-reissue-schema.mjs \
  /app/scripts/credit-approval-actor-schema.mjs \
  /app/scripts/ensure-credit-approval-actor-schema.mjs \
  /app/scripts/credit-approval-novelties-schema.mjs \
  /app/scripts/ensure-credit-approval-novelties-schema.mjs \
  /app/scripts/approval-shared-schema.mjs \
  /app/scripts/ensure-approval-shared-schema.mjs \
  /app/scripts/credit-approval-document-refresh-schema.mjs \
  /app/scripts/ensure-credit-approval-document-refresh-schema.mjs \
  /app/scripts/credit-approval-data-schema.mjs \
  /app/scripts/ensure-credit-approval-data-schema.mjs \
  /app/scripts/credit-approval-call-schema.mjs \
  /app/scripts/ensure-credit-approval-call-schema.mjs \
  /app/scripts/credit-sadmin-schema.mjs \
  /app/scripts/ensure-credit-sadmin-schema.mjs \
  /app/scripts/register-authorized-historical-annulment.mjs \
  /app/scripts/second-credit-authorization-schema.mjs \
  /app/scripts/ensure-second-credit-authorization-schema.mjs \
  /app/scripts/credit-mass-imei-correction-schema.mjs \
  /app/scripts/ensure-credit-mass-imei-correction-schema.mjs \
  /app/scripts/setup-merchant-applications.sql \
  /app/scripts/ensure-merchant-applications-schema.mjs \
  /app/scripts/retry-merchant-applications.mjs \
  /app/scripts/check-merchant-application-delivery.mjs \
  /app/scripts/setup-commissions.sql \
  /app/scripts/ensure-commissions-schema.mjs \
  /app/scripts/commissions-schema-install.mjs \
  /app/scripts/credit-due-reminders-schema.mjs \
  /app/scripts/ensure-credit-due-reminders-schema.mjs \
  /app/scripts/credit-overdue-data-schema.mjs \
  /app/scripts/ensure-credit-overdue-data-schema.mjs \
  /app/scripts/cuotavencida-whatsapp-schema.mjs \
  /app/scripts/ensure-cuotavencida-whatsapp-schema.mjs \
  /app/scripts/credit-welcome-voice-schema.mjs \
  /app/scripts/ensure-credit-welcome-voice-schema.mjs \
  /app/scripts/credit-welcome-recording-archive-schema.mjs \
  /app/scripts/ensure-credit-welcome-recording-archive-schema.mjs \
  ./scripts/
COPY --from=builder /app/lib/solicitudes-export-schema-statements.json ./lib/solicitudes-export-schema-statements.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json ./lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json ./lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/sara-economic-copy.json ./lib/integraciones/movil-ai/collections-live/sara-economic-copy.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/dapta-social-words.json ./lib/integraciones/movil-ai/collections-live/dapta-social-words.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/dapta-context-words.json ./lib/integraciones/movil-ai/collections-live/dapta-context-words.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/dapta-dialogue-words.json ./lib/integraciones/movil-ai/collections-live/dapta-dialogue-words.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json ./lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json
COPY --from=builder /app/lib/integraciones/movil-ai/collections-live/persisted-credit-status-copies.json ./lib/integraciones/movil-ai/collections-live/persisted-credit-status-copies.json
COPY --from=builder /app/lib/firmaseguro-draft-administration-schema.json ./lib/firmaseguro-draft-administration-schema.json
COPY --from=builder /app/scripts/generated/firmaseguro-portal.mjs ./scripts/generated/firmaseguro-portal.mjs
COPY --from=builder /app/scripts/verify-firmaseguro-portal-runtime.mjs ./scripts/verify-firmaseguro-portal-runtime.mjs
COPY --from=builder /app/scripts/verify-firmaseguro-portal-draft.mjs ./scripts/verify-firmaseguro-portal-draft.mjs
COPY --from=builder /app/scripts/start-finserpay.mjs ./scripts/start-finserpay.mjs

RUN chown -R node:node /app/.next /home/node
USER node

EXPOSE 3000

CMD ["node", "scripts/start-finserpay.mjs"]
