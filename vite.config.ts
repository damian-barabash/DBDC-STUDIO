import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// Сайт живёт в корне домена dbdcstudio.pl (public/CNAME), поэтому base = '/'.
// Вторая точка входа — внутренняя панель VULYK на /vulyk/ (не индексируется, в пререндер не попадает).
export default defineConfig(({ isSsrBuild }) => ({
  base: '/',
  plugins: [react()],
  build: isSsrBuild
    ? {}
    : {
        rollupOptions: {
          input: {
            main: fileURLToPath(new URL('./index.html', import.meta.url)),
            vulyk: fileURLToPath(new URL('./vulyk/index.html', import.meta.url)),
          },
        },
      },
}))
