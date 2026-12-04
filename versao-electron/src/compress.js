// Compressão: encontrar o MENOR arquivo que ainda mantém uma qualidade mínima garantida.
//
// Em vez de um valor fixo de qualidade, para cada codificador eficiente disponível (AV1 e H.265,
// na CPU e na GPU) o app faz uma busca binária no trecho de teste: comprime cada vez mais até a
// nota de qualidade chegar no limite escolhido. Ganha quem der o menor arquivo, a menos que seja
// muito mais lento para quase o mesmo tamanho.
//
// A nota é o VMAF (criado pela Netflix para medir qualidade como as pessoas percebem). O SSIM, usado
// na conversão, "pune" qualquer suavização de grão e reprova vídeos de câmera que estão ótimos;
// por isso aqui ele só entra se o FFmpeg não tiver o VMAF, e com um limite relativo ao próprio vídeo.
//
// No modo "tamanho alvo", calcula a taxa de bits que cabe no tamanho pedido e mede a qualidade
// que cada codificador consegue nessa taxa.

const fs = require("node:fs");
const path = require("node:path");
const benchmark = require("./benchmark");
const encoders = require("./encoders");
const ffmpeg = require("./ffmpeg");
const paths = require("./paths");
const system = require("./system");

/**
 * Limites de cada nível. VMAF: 95+ excelente, 90+ muito boa, 80+ boa. Sem VMAF, o limite de SSIM é
 * relativo: a nota da compressão mais leve menos a margem do nível.
 */
const LEVELS = {
  max: { vmaf: 88, ssimMargin: 0.03, audioKbps: 96, label: "Máxima compressão" },
  balanced: { vmaf: 94, ssimMargin: 0.012, audioKbps: 128, label: "Equilibrado" },
  // Reunião / gravação de tela: o que importa é o texto pequeno (código, tabelas, slides). A média do
  // VMAF esconde os momentos ruins (troca de tela, rolagem), então também exige um mínimo nos 5% piores
  // quadros. Calibrado numa gravação do Teams: abaixo de ~VMAF 86 o texto de uma tabela fica ilegível.
  screen: { vmaf: 93, vmafLow: 88, ssimMargin: 0.008, audioKbps: 96, label: "Reunião / tela" },
  target: { vmaf: 0, ssimMargin: 1, audioKbps: 96, label: "Tamanho alvo" },
};
const SEARCH_STEPS = 5;
// Vídeos curtos: um trecho de 5 s do meio. Vídeos longos: vários trechos espalhados, porque um trecho
// só pode cair numa parte fácil (numa reunião, um slide parado) e prometer uma qualidade que o resto
// do vídeo não tem.
const SAMPLE_SECONDS = 5;
const SPOTS = [0.15, 0.38, 0.62, 0.85];
const SPOT_SECONDS = 3;
const MULTI_MIN_DURATION = 60;

const x265Params = () =>
  encoders.isLowMemory() ? "log-level=error:frame-threads=1:pools=4:rc-lookahead=10" : "log-level=error";

/**
 * Faixa do parâmetro de qualidade de cada codificador (valor maior = arquivo menor e pior) e como
 * ele vira argumentos do FFmpeg.
 */
function profile(e) {
  // As faixas vão até o máximo que cada codificador aceita: em vídeos fáceis (tela, animação), a
  // qualidade mínima pode se manter mesmo nos valores mais altos.
  if (e.name === "libsvtav1") return { lo: 22, hi: 63, unit: "CRF", args: (q) => ["-preset", "6", "-crf", String(q)] };
  if (e.name === "libx265") return { lo: 18, hi: 45, unit: "CRF", args: (q) => ["-preset", "slow", "-crf", String(q), "-x265-params", x265Params()] };
  if (e.name.endsWith("_qsv")) return { lo: 18, hi: 51, unit: "qualidade", args: (q) => ["-preset", "veryslow", "-global_quality", String(q)] };
  if (e.name.endsWith("_nvenc")) return { lo: 18, hi: 51, unit: "CQ", args: (q) => ["-preset", "p7", "-tune", "hq", "-rc", "vbr", "-cq", String(q), "-b:v", "0"] };
  if (e.name.endsWith("_amf")) return { lo: 18, hi: 49, unit: "QP", args: (q) => ["-quality", "quality", "-rc", "cqp", "-qp_i", String(q), "-qp_p", String(q + 2)] };
  return null;
}

/** Argumentos para mirar numa taxa de bits (modo tamanho alvo). */
function bitrateArgs(e, kbps) {
  const k = (x) => `${Math.round(x)}k`;
  if (e.name === "libsvtav1") return ["-preset", "6", "-b:v", k(kbps)];
  if (e.name === "libx265") return ["-preset", "slow", "-b:v", k(kbps), "-x265-params", x265Params()];
  if (e.name.endsWith("_qsv")) return ["-preset", "veryslow", "-b:v", k(kbps), "-maxrate", k(kbps * 1.5), "-bufsize", k(kbps * 2)];
  if (e.name.endsWith("_nvenc")) return ["-preset", "p7", "-tune", "hq", "-rc", "vbr", "-b:v", k(kbps), "-maxrate", k(kbps * 1.5), "-bufsize", k(kbps * 2)];
  return ["-quality", "quality", "-rc", "vbr_peak", "-b:v", k(kbps), "-maxrate", k(kbps * 1.5)];
}

/** Monta os argumentos de vídeo a partir da escolha (nunca de argumentos vindos da interface). */
function videoArgs(option, height) {
  const e = encoders.find(option.encoder);
  if (!e || !profile(e)) throw new Error("Codificador desconhecido.");
  const codecArgs = option.kbps ? bitrateArgs(e, option.kbps) : profile(e).args(Math.round(option.q));
  const scale = height ? `scale=-2:${height}:flags=lanczos,` : "";
  return ["-vf", scale + encoders.pixelFormat(e), "-c:v", e.name, ...codecArgs, ...(e.codec === "hevc" ? ["-tag:v", "hvc1"] : [])];
}

/**
 * Os codificadores mais eficientes disponíveis. O AV1 da CPU (SVT-AV1) comprime mais e é bem mais
 * rápido que o x265 no modo lento; o x265 só entra quando não há SVT-AV1.
 */
function pickCandidates(hw) {
  const ok = (name) => hw.encoders.some((x) => x.name === name && x.available);
  const first = (names) => names.find(ok);
  return [
    first(["libsvtav1"]) || first(["libx265"]),
    first(["av1_nvenc", "av1_qsv", "av1_amf"]),
    first(["hevc_nvenc", "hevc_qsv", "hevc_amf"]),
  ]
    .filter(Boolean)
    .map(encoders.find);
}

let vmafAvailable = null;
async function hasVmaf() {
  if (vmafAvailable === null) {
    try {
      vmafAvailable = (await ffmpeg.run("ffmpeg", ["-hide_banner", "-filters"], { timeoutMs: 15000 })).stdout.includes("libvmaf");
    } catch {
      vmafAvailable = false;
    }
  }
  return vmafAvailable;
}

// Caminho dentro de um filtro do FFmpeg: barras normais e o ":" do drive escapado (C\:/...).
const filterPath = (f) => f.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "$1\\:").replace(/'/g, "");

/** Valor no percentil p (0–1) de uma lista já ordenada. */
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

/**
 * VMAF do trecho comprimido contra o original (reduzido do mesmo jeito, se for o caso).
 * Devolve { score: média, low: nota dos 5% piores quadros }.
 */
async function measureVmaf(encoded, video, sample, height) {
  const scale = height ? `scale=-2:${height}:flags=bicubic,` : "";
  const log = `${encoded}.vmaf.json`;
  const r = await ffmpeg.run("ffmpeg", [
    "-hide_banner", "-nostats",
    "-i", encoded,
    "-ss", sample.start.toFixed(3), "-t", sample.len.toFixed(3), "-i", video.path,
    "-lavfi", `[0:v]setpts=PTS-STARTPTS,format=yuv420p[d];[1:v]${scale}setpts=PTS-STARTPTS,format=yuv420p[r];[d][r]libvmaf=n_threads=4:n_subsample=2:log_fmt=json:log_path='${filterPath(log)}'`,
    "-f", "null", "-",
  ]);
  const m = r.stderr.match(/VMAF score:\s*([\d.]+)/);
  if (!m) return null;
  const score = parseFloat(m[1]);
  let low = score;
  try {
    const frames = JSON.parse(fs.readFileSync(log, "utf8")).frames
      .map((f) => f.metrics?.vmaf)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    if (frames.length) low = percentile(frames, 0.05);
  } catch {
    // Sem o registro por quadro, fica só a média.
  } finally {
    fs.rmSync(log, { force: true });
  }
  return { score, low };
}

/**
 * Prepara o trecho de teste. Em vídeos longos, junta vários trechos curtos espalhados num arquivo sem
 * perdas (x264 sem compressão), e os testes passam a usar esse arquivo como se fosse o vídeo.
 * Devolve { video, sample, text } — `video` é o original ou o arquivo de trechos.
 */
async function buildSample(video, tmp) {
  const single = async () => {
    const wanted = Math.min(video.duration, SAMPLE_SECONDS);
    const start = await benchmark.keyframeNear(video, Math.max(0, (video.duration - wanted) / 2), wanted);
    const len = Math.min(wanted, video.duration - start);
    return { video, sample: { start, len }, text: `${Math.round(len)} s do meio do vídeo` };
  };
  if (!(video.duration >= MULTI_MIN_DURATION)) return single();

  const ref = path.join(tmp, "trechos.mkv");
  const fps = video.fps > 0 && video.fps <= 120 ? video.fps : 30;
  const args = ["-y", "-hide_banner", "-loglevel", "error"];
  SPOTS.forEach((p) => args.push("-ss", (video.duration * p).toFixed(3), "-t", String(SPOT_SECONDS), "-i", video.path));
  // Taxa de quadros fixa: gravações do Teams/OBS costumam ter taxa variável, e o VMAF compara quadro a quadro.
  const chains = SPOTS.map((_, i) => `[${i}:v:0]fps=${fps.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p[v${i}]`).join(";");
  const inputs = SPOTS.map((_, i) => `[v${i}]`).join("");
  args.push(
    "-filter_complex", `${chains};${inputs}concat=n=${SPOTS.length}:v=1:a=0[out]`,
    "-map", "[out]", "-c:v", "libx264", "-qp", "0", "-preset", "ultrafast", ref
  );
  const r = await ffmpeg.run("ffmpeg", args);
  if (r.code !== 0 || !fs.existsSync(ref)) return single();
  const d = await ffmpeg.run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", ref]);
  const len = parseFloat(d.stdout);
  if (!(len > 1)) return single();
  return {
    video: { ...video, path: ref, hwDecode: false, duration: len, fps },
    sample: { start: 0, len },
    text: `${SPOTS.length} trechos de ${SPOT_SECONDS} s espalhados pelo vídeo`,
  };
}

const fmtGB = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(0)} MB`).replace(".", ",");

function qualityName(metric, score) {
  if (metric === "VMAF") return score >= 95 ? "Excelente" : score >= 90 ? "Muito boa" : score >= 80 ? "Boa" : score >= 70 ? "Razoável" : "Perda visível";
  return score >= 0.99 ? "Excelente" : score >= 0.98 ? "Muito boa" : score >= 0.95 ? "Boa" : "Perda visível";
}
const scoreText = (metric, score, low, showLow) => {
  const base = (metric === "VMAF" ? `VMAF ${score.toFixed(1)}` : `SSIM ${score.toFixed(4)}`).replace(".", ",");
  return showLow && metric === "VMAF" && Number.isFinite(low) ? `${base} · piores momentos ${low.toFixed(1).replace(".", ",")}` : base;
};

const compatNote = (codec) =>
  codec === "av1"
    ? "AV1 toca em navegadores, celulares recentes e no VLC; TVs e aparelhos mais antigos podem não abrir. Se precisar de compatibilidade total, escolha a opção H.265."
    : "H.265 toca na maioria dos celulares, TVs e computadores dos últimos anos.";

/**
 * Planeja a compressão. opts: { level: "max"|"balanced"|"screen"|"target", targetMB, maxHeight }.
 */
async function plan(hw, video, opts, onProgress = () => {}) {
  const level = LEVELS[opts.level] ? opts.level : "max";
  const conf = LEVELS[level];
  const height = opts.maxHeight && video.height > opts.maxHeight ? Number(opts.maxHeight) : null;
  const candidates = pickCandidates(hw);
  if (!candidates.length) throw new Error("Nenhum codificador AV1 ou H.265 disponível nesta máquina.");
  const audioBytesPerSec = video.audioCodec ? (conf.audioKbps * 1000) / 8 : 0;
  const metric = (await hasVmaf()) ? "VMAF" : "SSIM";

  let targetKbps = null;
  if (level === "target") {
    const targetBytes = Number(opts.targetMB) * 1048576;
    if (!(targetBytes > 0)) throw new Error("Informe o tamanho alvo em MB.");
    targetKbps = ((targetBytes / video.duration - audioBytesPerSec) * 8) / 1000;
    if (targetKbps < 150) {
      throw new Error(`${opts.targetMB} MB é pouco para ${Math.max(1, Math.round(video.duration / 60))} min de vídeo: sobraria menos de 150 kb/s para a imagem. Tente um tamanho maior ou reduza a resolução.`);
    }
  }

  // Os trechos sem perdas ocupam ~1/4 do vídeo cru (1080p: ~300 MB; 4K: ~1 GB).
  const rawBytes = (video.width || 1920) * (video.height || 1080) * 1.5 * (video.fps || 30) * SPOTS.length * SPOT_SECONDS;
  paths.ensureSpace(paths.workDir(), 300 * 1048576 + rawBytes / 4, "o teste de compressão");
  const mem = await system.memory();
  encoders.setLowMemory(mem.low);
  const tmp = paths.makeTemp("compressao");
  try {
    onProgress({ step: 0, total: 1, label: "Separando trechos do vídeo para o teste" });
    const sv = await buildSample(video, tmp);
    const sample = sv.sample;
    // Passa no nível: média acima do mínimo e, se o nível exigir, também nos piores momentos.
    const passes = (r, floor) => r.score >= floor && (metric !== "VMAF" || !conf.vmafLow || r.low >= conf.vmafLow);
    const stepsPer = level === "target" ? 1 : SEARCH_STEPS + (metric === "SSIM" ? 1 : 0);
    const totalSteps = candidates.length * stepsPer;
    let step = 0;
    const notes = [];

    // Codifica o trecho com uma escolha e mede tamanho, qualidade e velocidade.
    const test = async (e, choice, label) => {
      onProgress({ step: Math.min(++step, totalSteps), total: totalSteps, label });
      const out = path.join(tmp, `${e.name}-${choice.q ?? Math.round(choice.kbps)}.mp4`);
      const run = await benchmark.encodeSample(sv.video, sample, e, null, out, videoArgs({ encoder: e.name, ...choice }, height));
      const fps = benchmark.steadyFps(run);
      let q;
      if (metric === "VMAF") q = await measureVmaf(out, sv.video, sample, height);
      else {
        const s = (await benchmark.measureSsim(out, sv.video, sample, height))?.ssim;
        q = s == null ? null : { score: s, low: s };
      }
      const bytes = fs.statSync(out).size;
      fs.rmSync(out, { force: true });
      if (q == null) throw new Error(`não consegui medir a qualidade (${metric})`);
      return { ...choice, score: q.score, low: q.low, bytes, fps, overhead: benchmark.fixedCost(run, fps) };
    };

    const options = [];
    for (const e of candidates) {
      const prof = profile(e);
      const name = `${e.codec === "av1" ? "AV1" : "H.265"} · ${e.label}`;
      try {
        let result;
        let floor = conf.vmaf;
        if (level === "target") {
          result = await test(e, { kbps: targetKbps }, `Testando ${name} em ${Math.round(targetKbps)} kb/s`);
        } else {
          let best = null;
          if (metric === "SSIM") {
            // Sem VMAF: o limite é relativo à melhor nota que este vídeo alcança (grão, ruído…).
            const ceiling = await test(e, { q: prof.lo }, `${name}: medindo a qualidade máxima`);
            floor = ceiling.score - conf.ssimMargin;
            best = ceiling;
          }
          // Busca binária pelo maior valor de compressão que ainda passa no limite de qualidade.
          let lo = prof.lo;
          let hi = prof.hi;
          for (let i = 0; i < SEARCH_STEPS && lo <= hi; i++) {
            const q = Math.round((lo + hi) / 2);
            const r = await test(e, { q }, `${name}: testando ${prof.unit} ${q} (passo ${i + 1} de ${SEARCH_STEPS})`);
            if (passes(r, floor)) {
              best = r;
              lo = q + 1;
            } else {
              hi = q - 1;
            }
          }
          if (!best) {
            // Nem a compressão mais leve testada passou: usa o valor mais seguro e avisa.
            best = await test(e, { q: prof.lo }, `${name}: testando ${prof.unit} ${prof.lo}`);
          }
          best.belowFloor = !passes(best, floor);
          result = best;
        }
        options.push({
          id: e.name,
          encoder: e.name,
          codec: e.codec,
          kind: e.device,
          title: name,
          detail: result.kbps ? `${Math.round(result.kbps)} kb/s` : `${prof.unit} ${result.q}`,
          q: result.q ?? null,
          kbps: result.kbps ?? null,
          metric,
          score: result.score,
          low: result.low,
          scoreText: scoreText(metric, result.score, result.low, !!conf.vmafLow),
          qualityLabel: qualityName(metric, result.score),
          belowFloor: !!result.belowFloor,
          fps: result.fps,
          speedX: result.fps / video.fps,
          estBytes: Math.round((result.bytes / sample.len) * video.duration + audioBytesPerSec * video.duration),
          estSeconds: result.overhead + (video.duration * video.fps) / result.fps,
          recommended: false,
          reasons: [],
        });
      } catch (err) {
        notes.push(`${name} falhou neste vídeo e foi descartado (${err.message}).`);
      }
    }
    if (!options.length) throw new Error("Nenhum codificador conseguiu comprimir este vídeo.");

    const rec = choose(options, level);
    rec.recommended = true;
    describe(options, rec, video, conf, level, metric);
    if (height) notes.push(`A resolução será reduzida de ${video.width}×${video.height} para ${height}p. A nota de qualidade compara com o original já reduzido.`);
    if (height && level === "screen") notes.push("Reduzir a resolução deixa texto pequeno (código, tabelas) mais difícil de ler, mesmo com a nota boa. Para reuniões, prefira manter a original.");
    if (mem.low) notes.push("Pouca memória virtual: os codificadores de CPU estão em modo econômico (mais lentos).");
    if (rec.estBytes >= video.sizeBytes * 0.9) {
      notes.push("Este vídeo já está bem comprimido: o ganho de tamanho é pequeno sem perder qualidade.");
    }
    options.sort((a, b) => b.recommended - a.recommended || a.estBytes - b.estBytes);

    const pct = Math.floor((1 - rec.estBytes / video.sizeBytes) * 100);
    return {
      level,
      levelLabel: conf.label,
      metric,
      floorText: level === "target" ? `tamanho alvo de ${opts.targetMB} MB`
        : metric !== "VMAF" ? `até ${conf.ssimMargin.toString().replace(".", ",")} abaixo da melhor nota de SSIM`
        : conf.vmafLow ? `VMAF de pelo menos ${conf.vmaf} na média e ${conf.vmafLow} nos piores momentos`
        : `qualidade mínima VMAF ${conf.vmaf}`,
      sampleText: sv.text,
      audioKbps: video.audioCodec ? conf.audioKbps : 0,
      height,
      targetMB: level === "target" ? Number(opts.targetMB) : null,
      sampleSeconds: sample.len,
      originalBytes: video.sizeBytes,
      options,
      notes,
      summary: `Recomendado: ${rec.title}. De ${fmtGB(video.sizeBytes)} para ~${fmtGB(rec.estBytes)} (${pct >= 0 ? `${pct}% menor` : `${-pct}% maior`}), qualidade ${rec.qualityLabel.toLowerCase()}.`,
      estSeconds: rec.estSeconds,
      estBytes: rec.estBytes,
    };
  } finally {
    paths.removeTemp(tmp);
  }
}

/** Escolhe a recomendação: menor arquivo (ou melhor qualidade no tamanho alvo), sem exageros de tempo. */
function choose(options, level) {
  const valid = options.filter((o) => !o.belowFloor);
  const best = (list) => list.reduce((a, b) => (b.score > a.score ? b : a));
  if (level === "target" || !valid.length) {
    // Tamanho alvo, ou nenhum chegou ao mínimo: vale a melhor qualidade (empate técnico: o mais rápido).
    const top = best(options);
    const margin = options[0].metric === "VMAF" ? 1 : 0.002;
    return options.filter((o) => top.score - o.score < margin).reduce((a, b) => (b.fps > a.fps ? b : a));
  }
  const smallest = valid.reduce((a, b) => (b.estBytes < a.estBytes ? b : a));
  // Se outro for bem mais rápido (3× ou mais) e só até 15% maior, compensa mais.
  const faster = valid
    .filter((o) => o !== smallest && o.estSeconds * 3 <= smallest.estSeconds && o.estBytes <= smallest.estBytes * 1.15)
    .sort((a, b) => a.estBytes - b.estBytes)[0];
  return faster || smallest;
}

const dur = (s) => {
  s = Math.max(1, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
};

function describe(options, rec, video, conf, level, metric) {
  const valid = options.filter((o) => !o.belowFloor);
  const smallest = (valid.length ? valid : options).reduce((a, b) => (b.estBytes < a.estBytes ? b : a));
  for (const o of options) {
    const pct = Math.floor((1 - o.estBytes / video.sizeBytes) * 100);
    o.reasons.push(`De ${fmtGB(video.sizeBytes)} para ~${fmtGB(o.estBytes)} (${pct >= 0 ? `${pct}% menor` : `${-pct}% maior`}).`);
    o.reasons.push(`Qualidade ${o.qualityLabel.toLowerCase()} (${o.scoreText}). Tempo estimado: ~${dur(o.estSeconds)}.`);
    if (o.belowFloor) {
      o.reasons.push(metric === "VMAF"
        ? `Não chegou ao VMAF ${conf.vmaf}${conf.vmafLow ? ` (${conf.vmafLow} nos piores momentos)` : ""} nem com a compressão mais leve testada.`
        : "Não chegou ao limite de qualidade nem com a compressão mais leve testada.");
    }
    if (o === rec) {
      if (level === "target") o.reasons.push("É a opção com a melhor qualidade dentro do tamanho pedido.");
      else if (o.belowFloor) o.reasons.push("Nenhuma opção chegou à qualidade mínima: esta é a de melhor qualidade.");
      else if (o === smallest) o.reasons.push(`É o menor arquivo que mantém a qualidade mínima do nível "${conf.label}".`);
      else o.reasons.push(`Quase o mesmo tamanho do menor (${fmtGB(smallest.estBytes)}), mas ${Math.round(smallest.estSeconds / o.estSeconds)}× mais rápido.`);
      o.reasons.push(compatNote(o.codec));
    }
  }
}

module.exports = { plan, videoArgs, LEVELS };
