import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: '../server/static',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          echarts: ['echarts'],
          react: ['react', 'react-dom'],
        },
      },
    },
  },
  server: {
    port: 5178,
    proxy: {
      '/api': 'http://127.0.0.1:19426',
      '/auth': 'http://127.0.0.1:19426',
      '/health': 'http://127.0.0.1:19426',
    },
  },
});
