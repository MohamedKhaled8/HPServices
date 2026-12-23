import { createRequire } from 'module'
import { existsSync } from 'fs'
import { resolve } from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

dotenv.config({ path: resolve(process.cwd(), '.env') })
if (existsSync(resolve(process.cwd(), '.env.local'))) {
  dotenv.config({ path: resolve(process.cwd(), '.env.local'), override: true })
}

const require = createRequire(import.meta.url)

function telemetryDevMiddlewarePlugin(): Plugin {
  const attach = (middlewares: { use: (fn: unknown) => void }) => {
    const enginePath = require.resolve('./backend_service/telemetryEngine.js')
    delete require.cache[enginePath]
    const { createViteTelemetryMiddleware } = require(enginePath) as {
      createViteTelemetryMiddleware: () => unknown
    }
    middlewares.use(createViteTelemetryMiddleware())
  }

  return {
    name: 'hp-telemetry-local-api',
    configureServer(server) {
      attach(server.middlewares)
    },
    configurePreviewServer(server) {
      attach(server.middlewares)
    },
  }
}

function examsDevMiddlewarePlugin(): Plugin {
  return {
    name: 'hp-exams-local-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || ''
        const localApi = ['exams', 'getDriveToken', 'siteDatabase'].find((name) => url.startsWith(`/api/${name}`))
        if (!localApi) return next()
        try {
          const modPath = `./api/${localApi}.ts`
          const { tsImport } = await import('tsx/esm/api')
          const mod = await tsImport(modPath, import.meta.url)
          const handler = mod.default || mod
          const parsedUrl = new URL(url, 'http://localhost')
          const query: Record<string, string> = {}
          parsedUrl.searchParams.forEach((v, k) => { query[k] = v })
          let body: any = {}
          if (req.method === 'POST') {
            const chunks: Buffer[] = []
            for await (const chunk of req) chunks.push(Buffer.from(chunk))
            const raw = Buffer.concat(chunks).toString('utf8')
            if (raw) {
              try {
                body = JSON.parse(raw)
              } catch {
                res.statusCode = 400
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify({ error: 'Invalid JSON request body' }))
                return
              }
            }
          }
          res.statusCode = 200
          const vReq = { method: req.method, headers: req.headers, query, body }
          const vRes: any = {
            setHeader: (k: string, v: string) => res.setHeader(k, v),
            status: (code: number) => { res.statusCode = code; return vRes },
            json: (data: unknown) => {
              if (!res.headersSent) res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify(data))
            },
            end: (data?: string) => res.end(data),
          }
          await handler(vReq, vRes)
        } catch (err: any) {
          console.error('[examsDevMiddleware]', err)
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: err?.message || 'Local API middleware error' }))
          }
        }
      })
    },
  }
}

export default defineConfig({
  base: '/',
  resolve: {
    alias: [
      // The site's Firestore calls can continue on the Supabase copy when the daily limit is used up.
      {
        find: /^firebase\/firestore$/,
        replacement: fileURLToPath(new URL('./src/modules/databaseFallback/firestore.ts', import.meta.url)),
      },
    ],
  },
  plugins: [
    telemetryDevMiddlewarePlugin(),
    examsDevMiddlewarePlugin(),
    react(),
    nodePolyfills({
      include: ['buffer', 'stream', 'util', 'crypto', 'path', 'fs'],
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        entryFileNames: `assets/[name].[hash].js`,
        chunkFileNames: `assets/[name].[hash].js`,
        assetFileNames: `assets/[name].[hash].[ext]`
      }
    }
  },
  server: {
    port: 5173,
    open: false,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        secure: false,
      }
    }
  }
})
