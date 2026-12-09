// The 3D view's decoders (point-cloud decompression, mesh geometry, mesh textures) ship with the
// viewer instead of being fetched from a public CDN at run time, so a client's browser only ever
// loads code from the copy it opened. vite.config.js copies DECODER_FILES out of node_modules:
// the same package versions the 3D library would otherwise have asked the CDN for.

/** Where each decoder file is served (under the viewer's own folder) and where it comes from. */
export const DECODER_FILES = [
  { to: 'decoders/laz-perf/laz-perf.wasm', from: 'laz-perf/lib/laz-perf.wasm' },
  { to: 'decoders/draco/draco_decoder.js', from: 'three/examples/jsm/libs/draco/gltf/draco_decoder.js' },
  { to: 'decoders/draco/draco_wasm_wrapper.js', from: 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js' },
  { to: 'decoders/draco/draco_decoder.wasm', from: 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm' },
  { to: 'decoders/basis/basis_transcoder.js', from: 'three/examples/jsm/libs/basis/basis_transcoder.js' },
  { to: 'decoders/basis/basis_transcoder.wasm', from: 'three/examples/jsm/libs/basis/basis_transcoder.wasm' },
];

/**
 * The decoder folders for a viewer page at `pageUrl` (they sit beside the page). laz-perf's path
 * has no trailing slash and the other two do: that is how the 3D library joins each one.
 */
export function decoderPaths(pageUrl) {
  const at = (dir) => new URL(`./decoders/${dir}/`, pageUrl).href;
  return { lazPerf: at('laz-perf').replace(/\/$/, ''), draco: at('draco'), ktx2: at('basis') };
}
