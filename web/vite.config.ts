import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: { host: true },
  build: {
    rollupOptions: {
      output: {
        // 扫码库较大，单独打包，便于浏览器缓存
        manualChunks: {
          scanner: ['@zxing/browser', '@zxing/library'],
          supabase: ['@supabase/supabase-js'],
          react: ['react', 'react-dom', 'react-router-dom'],
          codes: ['jsbarcode', 'qrcode'],
        },
      },
    },
  },
})
