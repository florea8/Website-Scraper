import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // the dev server only serves files inside client/ unless told otherwise
  server: { fs: { allow: ['.', '../scraper/utils.js'] } },
})
