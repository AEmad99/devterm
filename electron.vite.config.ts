import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') }
    },
    build: {
      externalizeDeps: true,
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') }
      }
    }
  },
  preload: {
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') }
    },
    build: {
      externalizeDeps: true,
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    // Transformers.js + onnxruntime-web ship their own WebGPU/WASM backend
    // detection using dynamic import(). Prebundling with esbuild can mangle that
    // and break backend selection, so exclude them and let Vite serve them as-is.
    optimizeDeps: {
      exclude: ['@huggingface/transformers', 'onnxruntime-web']
    },
    // The speech-to-text Web Worker is emitted as an ES module.
    worker: {
      format: 'es'
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          'agent-window': resolve(__dirname, 'src/renderer/agent-window.html')
        }
      }
    },
    plugins: [
      react(),
      {
        name: 'strip-duplicate-ort-wasm',
        generateBundle(_options, bundle) {
          // Real runtime WASM files are copied verbatim from src/renderer/public/ort/.
          // Drop Vite's unused duplicate assets/ort-wasm-*.wasm (~23.5 MB).
          for (const fileName of Object.keys(bundle)) {
            if (fileName.startsWith('assets/ort-wasm-') && fileName.endsWith('.wasm')) {
              delete bundle[fileName]
            }
          }
        }
      }
    ]
  }
})
