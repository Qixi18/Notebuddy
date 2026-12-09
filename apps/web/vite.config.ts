import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 业务与认证统一经过 Gateway；本地 Gateway 默认监听 8080。
const nodeProcess = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
const apiTarget = nodeProcess?.env?.NB_API_TARGET ?? 'http://127.0.0.1:8080'

export default defineConfig({
  plugins: [react()],
  // Electron uses relative URLs. The container serves the SPA at the site root,
  // including when a nested browser route is refreshed.
  base: nodeProcess?.env?.NB_WEB_BASE ?? './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    watch: {
      // The editing tool writes atomic temp dirs next to source files on Windows.
      // Watching those transient paths can crash Vite with EBUSY.
      ignored: ['**/.*.tmpdir/**', '**/*.tmpdir/**'],
    },
    proxy: {
      '/api': apiTarget,
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          katex: ['katex'],
          markdown: ['react-markdown', 'remark-math', 'rehype-katex'],
          tiptap: ['@tiptap/react', '@tiptap/starter-kit', '@tiptap/core'],
        },
      },
    },
  },
})

