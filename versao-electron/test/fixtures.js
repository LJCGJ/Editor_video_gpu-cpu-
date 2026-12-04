// Vídeos de teste pequenos, gerados na hora pelo FFmpeg (rápidos de processar em qualquer máquina).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smartrender-testes-"));
const made = {};

function ffmpeg(args) {
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit", windowsHide: true });
}

/** Cria (uma vez por execução) e devolve o caminho de um vídeo de teste. */
function clip(name) {
  if (made[name]) return made[name];
  const out = path.join(dir, `${name}.mp4`);
  const tone = (hz) => ["-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000`];
  const h264 = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"];
  const aac = ["-c:a", "aac", "-b:a", "128k"];
  const specs = {
    // 640x360, 30 fps, 6 s, com áudio
    base: [...["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30"], ...tone(440), "-t", "6", ...h264, ...aac],
    // Mesmo formato do "base" (para a junção por cópia)
    igual: [...["-f", "lavfi", "-i", "smptehdbars=size=640x360:rate=30"], ...tone(660), "-t", "4", ...h264, ...aac],
    // Outra resolução e taxa de quadros, sem áudio
    diferente: [...["-f", "lavfi", "-i", "mandelbrot=size=480x270:rate=25"], "-t", "3", ...h264],
    // 70 s, pequeno: longo o bastante para o teste de compressão usar vários trechos espalhados
    longo: [...["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=15"], ...tone(330), "-t", "70", ...h264, ...aac],
    // 10-bit 4:2:2 (formato que muitas GPUs não decodificam)
    dezbits: [...["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30"], "-t", "3", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv422p10le"],
  };
  ffmpeg([...specs[name], out]);
  made[name] = out;
  return out;
}

/** Pasta vazia nova dentro da área de testes. */
function tempDir(name) {
  return fs.mkdtempSync(path.join(dir, `${name}-`));
}

function cleanup() {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

module.exports = { clip, tempDir, cleanup, dir };
