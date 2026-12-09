import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { createRequire } from 'module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const require = createRequire(import.meta.url);

// Load .env first, then .env.local (with override) to match Vite/Vercel local env precedence
dotenv.config({ path: resolve(__dirname, '.env') });
const envLocalPath = resolve(__dirname, '.env.local');
if (existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: true });
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

function loadHandler(filePath: string) {
  const fullPath = resolve(__dirname, filePath);
  delete require.cache[require.resolve(fullPath)];
  const mod = require(fullPath);
  return mod.default || mod;
}

function createVercelRequest(req: Request): any {
  return {
    ...req,
    method: req.method,
    headers: req.headers,
    query: req.query,
    body: req.body,
    cookies: req.cookies,
    socket: {
      remoteAddress: req.socket?.remoteAddress
    }
  };
}

function createVercelResponse(res: Response): any {
  return {
    ...res,
    json: (data: any) => res.json(data),
    send: (data?: any) => res.send(data),
    status: (code: number) => {
      res.status(code);
      return createVercelResponse(res);
    },
    end: (data?: any) => res.end(data),
    setHeader: res.setHeader.bind(res),
    getHeader: res.getHeader.bind(res),
    removeHeader: res.removeHeader.bind(res),
  };
}

async function setupRoutes() {
  const handlers = {
    '/getDriveToken': loadHandler('./api/getDriveToken.ts'),
    '/finalReviewVideoAccess': loadHandler('./api/finalReviewVideoAccess.ts'),
    '/finalReviewVideoStream': loadHandler('./api/finalReviewVideoStream.ts'),
    '/updateUserPassword': loadHandler('./api/updateUserPassword.ts'),
    '/exams': loadHandler('./api/exams.ts'),
  };

  const telemetryHandlers = {
    '/telemetry/session': loadHandler('./api/telemetry/session.ts'),
    '/telemetry/ingest': loadHandler('./api/telemetry/ingest.ts'),
    '/telemetry/query': loadHandler('./api/telemetry/query.ts'),
    '/telemetry/auth': loadHandler('./api/telemetry/auth.ts'),
  };

  for (const [path, handler] of Object.entries(handlers)) {
    app.all(`/api${path}`, async (req: Request, res: Response) => {
      try {
        const vercelReq = createVercelRequest(req);
        const vercelRes = createVercelResponse(res);
        await handler(vercelReq, vercelRes);
      } catch (err: any) {
        console.error(`Error in ${path}:`, err?.message || err, '\n', err?.stack || '');
        if (!res.headersSent) {
          res.status(500).json({
            error: 'Internal server error',
            detail: err?.message || String(err),
          });
        }
      }
    });
  }

  for (const [path, handler] of Object.entries(telemetryHandlers)) {
    app.all(`/api${path}`, async (req: Request, res: Response) => {
      try {
        const vercelReq = createVercelRequest(req);
        const vercelRes = createVercelResponse(res);
        await handler(vercelReq, vercelRes);
      } catch (err: any) {
        console.error(`Error in ${path}:`, err?.message || err, '\n', err?.stack || '');
        if (!res.headersSent) {
          res.status(500).json({
            error: 'Internal server error',
            detail: err?.message || String(err),
          });
        }
      }
    });
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled error:', err?.message || err, '\n', err?.stack || '');
    if (!res.headersSent) {
      res.status(500).json({
        error: 'Internal server error',
        detail: err?.message || String(err),
      });
    }
  });
}

async function main() {
  await setupRoutes();
  
  app.listen(PORT, () => {
    console.log(`API server running on http://localhost:${PORT}`);
  });
}

main().catch(console.error);