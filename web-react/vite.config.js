import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  base: '/kyc/',
  plugins: [react()],
  server: {
    proxy: {
      // Only keep local backend proxy if needed. Remove external proxy.
      '/master/api': {
        target: 'http://localhost:8085',
        changeOrigin: true,
        secure: false,
      },
      // ...existing code...
    },
  },
})
