// Offline, deterministic render of the two six-second Echo cuts.
// FFMPEG=/path/to/ffmpeg node scripts/render_landing_echo.mjs
import { spawn, execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ffmpeg = process.env.FFMPEG || "ffmpeg"
const out = fileURLToPath(new URL("../apps/web/public/landing/review/", import.meta.url))
const width = 1280, height = 720, fps = 30, rate = 44100
const { min, max, sqrt, exp, cos, sin, abs, PI } = Math
const clamp = x => min(1, max(0, x))
const bell = x => exp(-x * x)
const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x))
const rgb = Buffer.alloc(width * height * 3)

// A geometric wordmark drawn in the same burnt orange as the lacquer.
function title(x, y) {
  const a = abs(y)
  const e = x > -2.08 && x < -1.22 && (x < -1.87 || a > .30 || (a < .092 && x < -1.30))
  const c = Math.hypot(x + .61, y)
  const h = abs(x - .46)
  const o = Math.hypot(x - 1.55, y)
  return (a < .5 && (e || (h < .47 && (h > .26 || a < .1)))) ||
    (c < .517 && c > .304 && (x < -.61 || a > .102 + .11 * (x + .61))) ||
    (o < .517 && o > .303)
}

function frame(index) {
  const t = index / fps
  const macro = t < 2, overhead = t >= 2 && t < 4
  const angle = macro ? .12 : overhead ? 1.47 - .23 * (t - 2) : .46 + .06 * (t - 4)
  const s = sin(angle), c = cos(angle)
  const distance = macro ? 3.65 + t * .54 : overhead ? 12 - (t - 2) : 9.7 - .68 * (t - 4)
  const target = macro ? 3.74 : overhead ? 1.92 : 1.76 - .96 * smooth((t - 4.5) / .86)
  const camY = target + distance * s, camZ = -distance * c
  const pan = macro ? -.66 + .43 * t : 0
  const impact = t - 5.03
  const ballY = t < 4 ? 3.54 + .25 * sin(t * PI / 2) :
    impact < 0 ? 3.54 - 2.74 * ((t - 4) / 1.03) ** 2 : .8 - .56 * (1 - exp(-9 * impact)) + .13 * sin(16 * impact)
  const radius = .8
  const light = .24 * sin(t * 1.4)
  let seed = index + 1
  for (let j = 0, k = 0; j < height; j++) {
    const v = (.5 - (j + .5) / height) * .54
    const dy = v * c - s, dz = c + v * s
    for (let i = 0; i < width; i++) {
      const dx = (i + .5 - width * .5) / height * .54
      let r, g, b
      if (index >= 165) {
        const ink = title(dx * 7.32, v * 7.32)
        r = ink ? 22 : 255
        g = ink ? 20 : 79
        b = ink ? 18 : 22
      } else {
        // Intersect the camera ray with the sphere, then with the reflecting plane.
        const a = dx * dx + dy * dy + dz * dz
        const by = camY - ballY
        const dot = pan * dx + by * dy + camZ * dz
        const disc = dot * dot - a * (pan * pan + by * by + camZ * camZ - radius * radius)
        const hit = (-dot - sqrt(max(0, disc))) / a
        if (disc > 0 && by + hit * dy + ballY > 0) {
          const nx = (pan + hit * dx) / radius, ny = (by + hit * dy) / radius, nz = (camZ + hit * dz) / radius
          const facing = sqrt(disc / a) / radius
          const rx = dx + 2 * facing * nx, ry = dy + 2 * facing * ny, rz = dz + 2 * facing * nz
          const diffuse = clamp(.52 + .42 * ny - .48 * nx - .23 * nz)
          const rim = (1 - facing) ** 3
          const strip = bell((ry - .72 + .22 * rx) * 17) * smooth((-rx + light) * 4) * smooth(-rz * 7)
          const key = bell((rx + .52 - light) * 3.4) * bell((ry - .58) * 4) * smooth(-rz * 4)
          const edge = bell((rx - .8) * 16) * smooth(rz * 3) * bell(ry * 1.3)
          const shine = 105 * strip + 108 * key + 170 * edge + 138 * rim
          r = 102 + 168 * diffuse + shine
          g = 12 + 77 * diffuse ** 2 + shine
          b = 3 + 18 * diffuse + shine
        } else {
          // Two radial wave packets. Reflect the studio lights and the ball
          // around the local water normal, including the distorted red reflection.
          const d = camY / max(.001, -dy)
          const x = pan + dx * d, z = camZ + dz * d
          const rad = sqrt(x*x + z*z) + .0001
          const front = rad - (.67 + impact * 6.7)
          let slope = (t < 4 ? .018 : .002) * sin(5 * rad - 3 * t) / (1 + .1 * rad)
          if (overhead) slope += .18 * sin(rad * 9 - 7 * t) * bell((rad - 2) * .54)
          if (impact > 0) {
            slope += smooth(impact * 14) * (.51 * sin(front * 11) * bell(front * .94)
              + .24 * sin(front * 19) * bell((front + 1.18) * 1.12))
          }
          const mx = -slope * x / rad, mz = -slope * z / rad
          const h = 2 * (dx * mx + dy + dz * mz) / (1 + slope * slope)
          const rx = dx - h * mx, ry = dy - h, rz = dz - h * mz
          const q = ry + rx * .26
          const soft = bell((q - .81) * 4.6) + .78 * bell((q - .26) * 6)
          const band = bell((q - .58) * 23) + .65 * bell((q - 1.02) * 37)
          const glow = 22 + 168 * soft + 99 * band + 24 * rx
          const shade = 1 - .78 * bell(rad / (1 + .25 * ballY))
          const metal = glow * shade
          const along = -(x * rx - ballY * ry + z * rz)
          const miss = rad * rad + ballY * ballY - along * along / a
          const reflection = along > 0 ? smooth((radius * radius - miss + .07) * 6) : 0
          r = metal * .96 * (1 - reflection) + reflection * (154 + glow * .22)
          g = metal * (1 - reflection) + reflection * (31 + glow * .08)
          b = metal * 1.04 * (1 - reflection) + reflection * 9
        }
      }
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      const grain = (seed / 4294967296 - .5) * 5
      rgb[k++] = min(255, max(0, r + grain))
      rgb[k++] = min(255, max(0, g + grain))
      rgb[k++] = min(255, max(0, b + grain))
    }
  }
  return rgb
}

// A short score with a low pulse on contact and two softer echoes.
// The timeline samples the same PCM, one RMS value every 60 ms.
function score() {
  const samples = new Float32Array(rate * 6)
  for (const [start, hz, gain, decay] of [
    [0, 110, .27, 1.55], [.04, 330, .22, .7], [.5, 440, .11, .46], [1, 494, .14, .62],
    [2, 82.41, .31, 1.7], [2, 329.63, .2, .92], [2.75, 659.25, .12, .7],
    [3.5, 493.88, .18, .56], [4, 220, .19, .6], [4.5, 330, .12, .38],
    [5.03, 55, .54, .42], [5.03, 880, .22, .27], [5.21, 880, .1, .24], [5.39, 880, .06, .2],
  ]) {
    const first = Math.round(start * rate)
    for (let i = first; i < samples.length; i++) {
      const t = (i - first) / rate
      const p = 2 * PI * hz * t + (hz === 55 ? 6 * (1 - exp(-65 * t)) : 0)
      const tone = sin(p) + .32 * sin(2.002 * p) * exp(-4 * t) + .14 * sin(3.01 * p) * exp(-8 * t)
      samples[i] += gain * tone * (1 - exp(-200 * t)) * exp(-t / decay) * smooth((6 - i/rate) * 7)
    }
  }
  const rms = Array.from({ length: 100 }, (_, i) => {
    const block = samples.subarray(i * samples.length / 100, (i + 1) * samples.length / 100)
    return sqrt(block.reduce((sum, v) => sum + v*v, 0) / block.length)
  })
  const envelope = rms.map(v => Math.round(1 + 19 * sqrt(v / max(...rms))))
  writeFileSync(fileURLToPath(new URL("../apps/web/src/components/landing/v2/echo.json", import.meta.url)), JSON.stringify(envelope) + "\n")
  return samples
}

const work = mkdtempSync(join(tmpdir(), "echo-"))
const wav = join(work, "score.f32")
const movie = join(out, "echo.mp4")
const run = args => execFileSync(ffmpeg, ["-v", "error", "-y", ...args])
mkdirSync(out, { recursive: true })
try {
  writeFileSync(wav, score())
  // Render just once. Both cuts share frames 0–149 and 165–179.
  const encoder = spawn(ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-s", width + "x" + height,
    "-pix_fmt", "rgb24", "-r", fps, "-i", "pipe:0", "-f", "f32le", "-ar", rate, "-ac", "1", "-i", wav,
    "-filter_complex", [
      "[0:v]scale=960:540:flags=lanczos,format=yuv420p,split=3[a][b][v2]",
      "[a]trim=end_frame=150[start]",
      "[b]trim=start_frame=165,setpts=PTS-STARTPTS,loop=1:15:0[title]",
      "[start][title][v2]concat=n=3:v=1:a=0[v]",
      "[1:a]aloop=1:" + rate * 6 + "[music]",
    ].join(";"), "-map", "[v]", "-map", "[music]", "-r", fps, "-c:v", "libx264", "-crf", "17",
    "-g", "30", "-c:a", "aac", "-b:a", "112k", "-movflags", "+faststart", movie],
    { stdio: ["pipe", "inherit", "inherit"] })
  const done = once(encoder, "close")
  for (let i = 0; i < 180; i++) {
    if (!encoder.stdin.write(frame(i))) await once(encoder.stdin, "drain")
  }
  encoder.stdin.end()
  if ((await done)[0] !== 0) throw new Error("Echo render failed")
  for (const [name, at, size] of [
    ["macro", 1, 192], ["overhead", 3, 192], ["fall", 4.7, 192], ["title", 5.3, 192],
    ["before", 4.9, 960], ["after", 11.3, 960],
  ]) {
    run(["-ss", at, "-i", movie, "-frames:v", "1", "-vf", "scale=" + size + ":-2", "-q:v", "2", join(out, name + ".jpg")])
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
