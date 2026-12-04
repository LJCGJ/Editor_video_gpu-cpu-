// Testes de ponta a ponta com FFmpeg de verdade. Não dependem do hardware: numa máquina sem GPU
// (como as do GitHub Actions) todos os caminhos usam só a CPU, e as verificações continuam valendo.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const fixtures = require("./fixtures");
const hardware = require("../src/hardware");
const probe = require("../src/probe");
const benchmark = require("../src/benchmark");
const join = require("../src/join");
const compress = require("../src/compress");
const paths = require("../src/paths");
const ffmpeg = require("../src/ffmpeg");
const { Converter } = require("../src/convert");

let hw;
const work = fixtures.tempDir("trabalho");
const out = fixtures.tempDir("saida");

test.before(async () => {
  paths.configure({ workDir: work });
  hw = await hardware.detect();
});
test.after(() => {
  paths.configure({ workDir: null });
  fixtures.cleanup();
});

/** Roda um trabalho do Converter e devolve o evento de fim (ou lança o erro). */
const run = (start) =>
  new Promise((resolve, reject) => {
    const c = new Converter((ev, p) => {
      if (ev === "conversion-done") resolve(p);
      if (ev === "conversion-error") reject(new Error(p));
    });
    start(c);
  });

const duration = async (f) =>
  parseFloat((await ffmpeg.run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f])).stdout);

const leftoverTemps = () => fs.readdirSync(work).filter((n) => n.startsWith("smartrender-"));

test("hardware: detecta a CPU e ao menos o x264", () => {
  assert.ok(hw.cpuName.length > 0);
  assert.ok(hw.cpuThreads >= 1);
  assert.ok(hw.encoders.find((e) => e.name === "libx264").available, "o FFmpeg precisa do libx264");
  console.log(`  GPUs: ${hw.gpus.map((g) => g.name).join(", ") || "nenhuma"} | codificadores: ${hw.encoders.filter((e) => e.available).map((e) => e.name).join(", ")}`);
});

test("análise do vídeo: formato, áudio e 10-bit 4:2:2", async () => {
  const v = await probe.analyze(fixtures.clip("base"));
  assert.equal(v.codec, "h264");
  assert.equal(v.width, 640);
  assert.equal(v.audioCodec, "aac");
  assert.ok(Math.abs(v.duration - 6) < 0.2);
  const d = await probe.analyze(fixtures.clip("dezbits"));
  assert.equal(d.bitDepth, 10);
  assert.equal(d.chroma, "4:2:2");
  assert.ok(d.warnings.some((w) => w.includes("8-bit 4:2:0")));
});

test("benchmark + conversão: recomenda, converte e acerta a duração", async () => {
  const v = await probe.analyze(fixtures.clip("base"));
  const b = await benchmark.run(hw, v, "h264", "speed");
  assert.ok(b.options.length >= 1);
  const rec = b.options.find((o) => o.recommended);
  assert.ok(rec && rec.estSeconds > 0 && rec.estBytes > 0);
  assert.equal(leftoverTemps().length, 0, "o teste de 5 s não pode deixar temporários");

  const file = path.join(out, "convertido.mp4");
  const done = await run((c) => c.start(v, rec, "speed", file));
  assert.equal(done.outPath, file);
  assert.ok(fs.existsSync(file) && !fs.existsSync(file + ".parcial"));
  assert.ok(Math.abs((await duration(file)) - v.duration) < 0.2);
});

test("cancelamento: não sobra nem o vídeo nem o .parcial", async () => {
  const v = await probe.analyze(fixtures.clip("base"));
  const cpu = (await benchmark.run(hw, v, "h264", "quality")).options.find((o) => o.kind === "cpu");
  const file = path.join(out, "cancelado.mp4");
  const msg = await new Promise((resolve) => {
    const c = new Converter((ev, p) => {
      if (ev === "conversion-progress" && p.percent > 0) c.cancel();
      if (ev === "conversion-error") resolve(p);
      if (ev === "conversion-done") resolve("TERMINOU ANTES DE CANCELAR");
    });
    c.start(v, cpu, "quality", file);
  });
  if (msg === "TERMINOU ANTES DE CANCELAR") return; // máquina rápida demais para um vídeo de 6 s
  assert.match(msg, /cancelada/);
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!fs.existsSync(file) && !fs.existsSync(file + ".parcial"));
});

test("junção por cópia: mesmo formato vira um arquivo só, sem recodificar", async () => {
  const clips = [await probe.analyze(fixtures.clip("base")), await probe.analyze(fixtures.clip("igual"))];
  const p = await join.plan(hw, clips, "h264", "speed");
  assert.equal(p.mode, "copy");
  const file = path.join(out, "juncao-copia.mp4");
  await run((c) => c.startJoin(clips, p, "speed", file));
  assert.ok(Math.abs((await duration(file)) - 10) < 0.2);
});

test("junção com recodificação: resolução, quadros e áudio diferentes", async () => {
  const clips = [await probe.analyze(fixtures.clip("base")), await probe.analyze(fixtures.clip("diferente"))];
  const p = await join.plan(hw, clips, "h264", "speed");
  assert.equal(p.mode, "encode");
  const file = path.join(out, "juncao-recodificada.mp4");
  await run((c) => c.startJoin(clips, p, "speed", file));
  const info = await probe.analyze(file);
  assert.equal(info.width, 640);
  assert.equal(info.audioCodec, "aac", "o trecho sem áudio ganha silêncio");
  assert.ok(Math.abs(info.duration - 9) < 0.3);
});

test("compressão: encontra um arquivo menor e comprime de verdade", async () => {
  const v = await probe.analyze(fixtures.clip("base"));
  const p = await compress.plan(hw, v, { level: "max" });
  const rec = p.options.find((o) => o.recommended);
  assert.ok(rec, "precisa recomendar uma opção");
  assert.ok(["VMAF", "SSIM"].includes(p.metric));
  const file = path.join(out, "comprimido.mp4");
  const done = await run((c) => c.startCompress(v, p, rec, file));
  assert.ok(done.bytes < v.sizeBytes, `deveria ficar menor: ${done.bytes} >= ${v.sizeBytes}`);
  assert.ok(Math.abs((await duration(file)) - v.duration) < 0.3);
  console.log(`  ${rec.title}: ${(v.sizeBytes / 1e6).toFixed(1)} MB -> ${(done.bytes / 1e6).toFixed(1)} MB (${rec.scoreText})`);
});

test("compressão Reunião / tela: testa vários trechos e exige qualidade nos piores momentos", async () => {
  const v = await probe.analyze(fixtures.clip("longo"));
  const p = await compress.plan(hw, v, { level: "screen" });
  assert.equal(p.level, "screen");
  assert.match(p.sampleText, /4 trechos/, "vídeo longo deve ser testado em vários trechos");
  assert.ok(p.sampleSeconds > 10 && p.sampleSeconds < 14, `trechos somam ~12 s: ${p.sampleSeconds}`);
  const rec = p.options.find((o) => o.recommended);
  assert.ok(rec, "precisa recomendar uma opção");
  for (const o of p.options) assert.ok(Number.isFinite(o.low) && o.low <= o.score + 1e-9, "nota dos piores momentos ≤ média");
  if (p.metric === "VMAF" && !rec.belowFloor) {
    assert.ok(rec.score >= compress.LEVELS.screen.vmaf && rec.low >= compress.LEVELS.screen.vmafLow);
    assert.match(rec.scoreText, /piores momentos/);
  }
  // Estimativa para o vídeo inteiro (70 s), não para os 12 s de trechos.
  assert.ok(rec.estBytes > 0 && rec.estSeconds > 0);
  fs.readdirSync(work).forEach((d) => assert.ok(!d.includes("compressao"), "pasta temporária da análise deve ser apagada"));
});

test("compressão com tamanho alvo e redução de resolução", async () => {
  const v = await probe.analyze(fixtures.clip("base"));
  const p = await compress.plan(hw, v, { level: "target", targetMB: 0.5, maxHeight: 240 });
  assert.equal(p.height, 240);
  const rec = p.options.find((o) => o.recommended);
  const file = path.join(out, "alvo.mp4");
  await run((c) => c.startCompress(v, p, rec, file));
  const info = await probe.analyze(file);
  assert.equal(info.height, 240);
  assert.ok(info.sizeBytes < 0.5 * 1048576 * 1.3, `tamanho alvo estourou demais: ${info.sizeBytes}`);
});
