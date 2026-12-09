import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 业务与认证统一经过 Gateway；本地 Gateway 默认监听 8080。
const nodeProcess = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
const apiTarget = nodeProcess?.env?.NB_API_TARGET ?? 'http://127.0.0.1:8080'

export default defineConfig({
  plugins: [react()],
  // 相对基址：打包版由 Electron 以自定义协议或 file:// 加载时，根绝对路径会解析到
  // 来源根目录而非产物目录（ADR-0018）。相对路径对 dev server 与生产部署同样成立。
  base: './',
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

