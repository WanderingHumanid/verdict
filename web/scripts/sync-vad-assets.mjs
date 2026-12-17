// MicVAD uses the legacy model and Vite bundles the ONNX JavaScript glue.
// The other WASM variants include files over the Pages 25 MiB limit.
import { copyFileSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "public", "vad");
mkdirSync(target, { recursive: true });
const files = new Map([
  ["silero_vad_legacy.onnx", "@ricky0123/vad-web"],
  ["vad.worklet.bundle.min.js", "@ricky0123/vad-web"],
  ["ort-wasm-simd-threaded.wasm", "onnxruntime-web"],
]);
for (const [file, pkg] of files) {
  copyFileSync(join(root, "node_modules", pkg, "dist", file), join(target, file));
}
// Clean only previously generated variants when upgrading an existing checkout.
for (const file of readdirSync(target)) {
  if (!files.has(file) && /^(ort[.\w-]*\.(wasm|mjs)|silero_vad_v[56]\.onnx)$/.test(file)) {
    unlinkSync(join(target, file));
  }
}
