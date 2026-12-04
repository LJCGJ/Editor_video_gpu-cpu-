// Testes rápidos, sem FFmpeg: regras de recomendação, parâmetros, pastas e modo portátil.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const recommend = require("../src/recommend");
const encoders = require("../src/encoders");
const paths = require("../src/paths");
const join = require("../src/join");
const datadir = require("../src/datadir");

const opt = (kind, fps, ssim, mb) => ({
  id: kind, kind, title: kind.toUpperCase(), detail: "", gpuEncoder: kind !== "cpu" ? "h264_qsv" : null,
  cpuEncoder: kind !== "gpu" ? "libx264" : null, gpuShare: kind === "gpu" ? 1 : 0.5, hwDecode: true,
  fps, speedX: fps / 30, ssim, ssimDb: 0, estSeconds: 900 / fps, estBytes: mb * 1048576,
  score: 0, recommended: false, eligible: true, reasons: [],
});
const recommended = (opts) => opts.find((o) => o.recommended).kind;

test("recomendação: híbrido com pouco ganho não é recomendado", () => {
  const opts = [opt("gpu", 200, 0.995, 120), opt("cpu", 100, 0.996, 100), opt("hybrid", 210, 0.995, 110)];
  recommend.rank(opts, "speed", true);
  assert.equal(recommended(opts), "gpu");
  const h = opts.find((o) => o.kind === "hybrid");
  assert.equal(h.eligible, false);
});

test("recomendação: híbrido com ganho real vence em velocidade", () => {
  const opts = [opt("gpu", 200, 0.995, 120), opt("cpu", 100, 0.996, 100), opt("hybrid", 260, 0.995, 110)];
  recommend.rank(opts, "speed", false);
  assert.equal(recommended(opts), "hybrid");
});

test("recomendação: qualidade escolhe a CPU quando a GPU perde nitidez", () => {
  const opts = [opt("gpu", 200, 0.97, 100), opt("cpu", 50, 0.999, 100)];
  recommend.rank(opts, "quality", false);
  assert.equal(recommended(opts), "cpu");
});

test("recomendação: só CPU (máquina sem GPU) recomenda a CPU", () => {
  const opts = [opt("cpu", 80, 0.995, 100)];
  const summary = recommend.rank(opts, "speed", false);
  assert.equal(recommended(opts), "cpu");
  assert.match(summary, /Recomendado/);
});

test("codificadores: parâmetros por objetivo e modo econômico de memória", () => {
  const x264 = encoders.find("libx264");
  assert.deepEqual(encoders.videoArgs(x264, "speed", true).slice(0, 4), ["-vf", "format=yuv420p", "-c:v", "libx264"]);
  encoders.setLowMemory(true);
  assert.ok(encoders.codecArgs(x264, "quality", true).includes("-rc-lookahead"));
  encoders.setLowMemory(false);
  assert.ok(!encoders.codecArgs(x264, "quality", true).includes("-rc-lookahead"));
  assert.ok(encoders.videoArgs(encoders.find("libx265"), "size", true).includes("hvc1"), "H.265 em MP4 precisa da tag hvc1");
});

test("junção: detecta quando dá para emendar sem recodificar", () => {
  const a = { codec: "h264", width: 640, height: 360, fps: 30, pixFmt: "yuv420p", profile: "High", audioCodec: "aac", audioSampleRate: 48000, audioChannels: 1 };
  assert.deepEqual(join.copyBlockers([a, { ...a }]), []);
  const b = { ...a, width: 1280, height: 720, audioCodec: null };
  const why = join.copyBlockers([a, b]);
  assert.ok(why.some((w) => w.includes("resoluções")) && why.some((w) => w.includes("áudio")));
});

test("pastas: limpeza não apaga pasta em uso e apaga a de processo que já terminou", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sr-pastas-"));
  paths.configure({ workDir: base });
  const morto = path.join(base, "smartrender-morto");
  fs.mkdirSync(morto);
  fs.writeFileSync(path.join(morto, ".dono"), "999999");
  const emUso = paths.makeTemp("em-uso");
  paths.cleanupLeftovers();
  assert.equal(fs.existsSync(morto), false);
  assert.equal(fs.existsSync(emUso), true);
  paths.removeTemp(emUso);
  assert.equal(fs.existsSync(emUso), false);
  assert.throws(() => paths.ensureSpace(base, 1e18, "teste"), /Espaço insuficiente/);
  paths.configure({ workDir: null });
  fs.rmSync(base, { recursive: true, force: true });
});

test("modo portátil: arquivo marcador move os dados do app", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sr-portatil-"));
  const set = {};
  const fakeApp = {
    isPackaged: false,
    getAppPath: () => root,
    getPath: (k) => set[k] || path.join(root, "padrao"),
    setPath: (k, v) => (set[k] = v),
  };
  const before = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  delete process.env.SMARTRENDER_DATA;
  try {
    assert.equal(datadir.apply(fakeApp).portable, false, "sem marcador, fica no padrão");
    fs.writeFileSync(path.join(root, "pasta-de-dados.txt"), "");
    const info = datadir.apply(fakeApp);
    assert.equal(info.portable, true);
    assert.equal(set.userData, path.join(root, "dados"));
    assert.equal(set.temp, path.join(root, "dados", "temp"));
  } finally {
    // No Linux TEMP/TMP podem não existir: não deixar o texto "undefined" no lugar.
    for (const k of ["TEMP", "TMP"]) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
