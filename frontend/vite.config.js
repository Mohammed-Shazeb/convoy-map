import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    headers: {
      // Google Identity Services uses a popup and postMessage for sign-in.
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    },
  },
})
