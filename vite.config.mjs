// vite.config.js
import { defineConfig } from 'vite'

// DEV: small plugin that stubs /api/ping (prevents ECONNREFUSED when backend is down)
// Remove or disable this plugin when you run a real backend.
const devApiStub = () => ({
  name: 'dev-api-stub',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      // Simple stub for /api/ping
      if (req.url && req.url.startsWith('/api/ping')) {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: true, env: 'vite-dev-stub', timestamp: Date.now() }))
        return
      }
      next()
    })
  }
})

export default defineConfig({
  plugins: [devApiStub()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
      }
    }
  }
})
