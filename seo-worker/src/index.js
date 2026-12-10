import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import fontBold from '../assets/DejaVuSans-Bold.ttf';
import fontRegular from '../assets/DejaVuSans.ttf';
import { handleSeoRequest } from './worker.js';

const fontBuffers = [new Uint8Array(fontRegular), new Uint8Array(fontBold)];

export default {
  async fetch(request, env, ctx) {
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    return handleSeoRequest(request, env, ctx, {
      wasmModule: resvgWasm,
      fontBuffers,
      cache,
    });
  },
};
