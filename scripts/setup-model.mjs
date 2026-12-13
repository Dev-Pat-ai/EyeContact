import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'

const modelUrl = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'
const sha256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
const destination = new URL('../public/vision/', import.meta.url)
const model = new URL('face_landmarker.task', destination)
const wasm = new URL('../node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url)
const onnxRuntime = new URL('../node_modules/onnxruntime-web/dist/', import.meta.url)
const notices = new URL('../public/third-party/', import.meta.url)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

await mkdir(destination, { recursive: true })
const cached = await readFile(model).catch((error) => {
  if (error.code !== 'ENOENT') throw error
})
if (!cached || hash(cached) !== sha256) {
  console.log('Downloading the pinned Face Landmarker model from Google…')
  const response = await fetch(modelUrl, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`Model download returned HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (hash(bytes) !== sha256) throw new Error('Face Landmarker model checksum mismatch.')
  const temporary = new URL(`face_landmarker.${process.pid}.tmp`, destination)
  await writeFile(temporary, bytes)
  await rename(temporary, model)
}
for (const file of (await readdir(wasm)).filter((name) => name.startsWith('vision_wasm_module_'))) {
  await copyFile(new URL(file, wasm), new URL(file, destination))
}
for (const file of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  await copyFile(new URL(file, onnxRuntime), new URL(file, destination))
}

await mkdir(notices, { recursive: true })
for (const [name, file] of [
  ['@mediapipe/tasks-vision', 'LICENSE'],
  ['@mediapipe/tasks-vision', 'NOTICE'],
  ['mediabunny', 'LICENSE'],
  ['react', 'LICENSE'],
  ['react-dom', 'LICENSE'],
  ['scheduler', 'LICENSE'],
  ['vite', 'LICENSE.md'],
]) {
  const source = new URL(`../node_modules/${name}/${file}`, import.meta.url)
  const target = new URL(`${name.split('/').at(-1)}-${file.replace('.md', '')}.txt`, notices)
  await copyFile(source, target)
}
