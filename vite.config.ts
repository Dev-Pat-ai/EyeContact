import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  optimizeDeps: { include: ['@mediapipe/tasks-vision', 'mediabunny'] },
  worker: { format: 'es' },
  server: { headers: { 'Content-Security-Policy': "connect-src 'self' ws://localhost:* ws://127.0.0.1:*" } },
})
