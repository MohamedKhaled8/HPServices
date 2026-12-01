import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { createRequire } from 'module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const require = createRequire(import.meta.url);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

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
      } catch (err) {
        console.error(`Error in ${path}:`, err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Internal server error' });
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
      } catch (err) {
        console.error(`Error in ${path}:`, err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Internal server error' });
        }
      }
    });
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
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