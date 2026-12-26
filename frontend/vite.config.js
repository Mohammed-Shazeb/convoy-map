import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, import.meta.dirname)
  const define = {}
  if (command === 'build') {
    for (const [key, fallback] of Object.entries({
      VITE_API_BASE_URL: '/api',
      VITE_SOCKET_URL: '/',
    })) {
      const value = env[key] || fallback
      const url = new URL(value, 'https://example.invalid')
      const local = /^(localhost|127\..*|0\.0\.0\.0|\[::1\])$/.test(url.hostname)
      if (!local && url.protocol !== 'https:') throw new Error(`${key} must use HTTPS`)
      define[`import.meta.env.${key}`] = JSON.stringify(local ? fallback : value)
    }
  }
  return {
  define,
  plugins: [react()],
  server: {
    headers: {
      // Google Identity Services uses a popup and postMessage for sign-in.
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    },
  },
  }
})
