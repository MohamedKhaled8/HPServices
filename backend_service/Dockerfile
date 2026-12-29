# نسخة احتياطية من الموقع نفسه (siteServer.js). لو البناء فشل، السيرفر يشتغل عادي من غيرها.
FROM node:22-slim AS site
ARG SITE_BRANCH=master
# تغيير الرقم ده بيجيب آخر نسخة من الموقع
ARG SITE_VERSION=1
ENV VITE_API_URL=https://mohamedkhaled0551-hpservices-backend.hf.space
RUN apt-get update && apt-get install -y git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN echo "site $SITE_VERSION" \
    && ( git clone --depth 1 --branch "$SITE_BRANCH" https://github.com/MohamedKhaled8/HPServices.git /site \
    && cd /site && npm ci && npm run build && npm run build:api && npm prune --omit=dev && rm -rf .git ) \
    || ( echo "SITE COPY NOT BUILT" && rm -rf /site && mkdir -p /site )

FROM node:18-slim

# تثبيت مكتبات النظام اللازمة لتشغيل Chrome/Playwright
RUN apt-get update && apt-get install -y \
    wget \
    gnupg \
    && apt-get install -y libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 \
    && rm -rf /var/lib/apt/lists/*

# إعداد مجلد العمل
WORKDIR /app

# نسخ ملفات المشروع
COPY package*.json ./
COPY server.js automationCrypto.js selfHealingSelector.js telemetryEngine.js cuitCore.js cuitAutomation.js siteDocs.js videoRelay.js siteServer.js ./

# تثبيت المكتبات
RUN npm install

# تثبيت متصفحات Playwright وتوابعها
RUN npx playwright install --with-deps chromium

COPY --from=site /site /site

# فتح البورت 7860 (هذا هو البورت الرسمي لـ Hugging Face)
EXPOSE 7860

# تغيير بورت السيرفر ليعمل على 7860 عبر متغير البيئة
ENV PORT=7860

# تشغيل السيرفر
CMD ["node", "server.js"]
