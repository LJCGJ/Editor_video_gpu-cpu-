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
  target: { vmaf: 0, ssimMargin: 1, audioKbps: 96, label: "Tamanho alvo" },
};
const SAMPLE_SECONDS = 5;
const SEARCH_STEPS = 5;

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

/** VMAF (0–100) do trecho comprimido contra o original, reduzido do mesmo jeito se for o caso. */
async function measureVmaf(encoded, video, sample, height) {
  const scale = height ? `scale=-2:${height}:flags=bicubic,` : "";
  const r = await ffmpeg.run("ffmpeg", [
    "-hide_banner", "-nostats",
    "-i", encoded,
    "-ss", sample.start.toFixed(3), "-t", sample.len.toFixed(3), "-i", video.path,
    "-lavfi", `[0:v]setpts=PTS-STARTPTS,format=yuv420p[d];[1:v]${scale}setpts=PTS-STARTPTS,format=yuv420p[r];[d][r]libvmaf=n_threads=4:n_subsample=2`,
    "-f", "null", "-",
  ]);
  const m = r.stderr.match(/VMAF score:\s*([\d.]+)/);
  return m ? parseFloat(m[1]) : null;
}

const fmtGB = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(0)} MB`).replace(".", ",");

function qualityName(metric, score) {
  if (metric === "VMAF") return score >= 95 ? "Excelente" : score >= 90 ? "Muito boa" : score >= 80 ? "Boa" : score >= 70 ? "Razoável" : "Perda visível";
  return score >= 0.99 ? "Excelente" : score >= 0.98 ? "Muito boa" : score >= 0.95 ? "Boa" : "Perda visível";
}
const scoreText = (metric, score) => (metric === "VMAF" ? `VMAF ${score.toFixed(1)}` : `SSIM ${score.toFixed(4)}`).replace(".", ",");

const compatNote = (codec) =>
  codec === "av1"
    ? "AV1 toca em navegadores, celulares recentes e no VLC; TVs e aparelhos mais antigos podem não abrir. Se precisar de compatibilidade total, escolha a opção H.265."
    : "H.265 toca na maioria dos celulares, TVs e computadores dos últimos anos.";

/**
 * Planeja a compressão. opts: { level: "max"|"balanced"|"target", targetMB, maxHeight }.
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

  paths.ensureSpace(paths.workDir(), 300 * 1048576, "o teste de compressão");
  const mem = await system.memory();
  encoders.setLowMemory(mem.low);
  const tmp = paths.makeTemp("compressao");
  try {
    const wanted = Math.min(video.duration, SAMPLE_SECONDS);
    const start = await benchmark.keyframeNear(video, Math.max(0, (video.duration - wanted) / 2), wanted);
    const sample = { start, len: Math.min(wanted, video.duration - start) };
    const stepsPer = level === "target" ? 1 : SEARCH_STEPS + (metric === "SSIM" ? 1 : 0);
    const totalSteps = candidates.length * stepsPer;
    let step = 0;
    const notes = [];

    // Codifica o trecho com uma escolha e mede tamanho, qualidade e velocidade.
    const test = async (e, choice, label) => {
      onProgress({ step: Math.min(++step, totalSteps), total: totalSteps, label });
      const out = path.join(tmp, `${e.name}-${choice.q ?? Math.round(choice.kbps)}.mp4`);
      const run = await benchmark.encodeSample(video, sample, e, null, out, videoArgs({ encoder: e.name, ...choice }, height));
      const fps = benchmark.steadyFps(run);
      const score = metric === "VMAF"
        ? await measureVmaf(out, video, sample, height)
        : (await benchmark.measureSsim(out, video, sample, height))?.ssim;
      const bytes = fs.statSync(out).size;
      fs.rmSync(out, { force: true });
      if (score == null) throw new Error(`não consegui medir a qualidade (${metric})`);
      return { ...choice, score, bytes, fps, overhead: benchmark.fixedCost(run, fps) };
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
            if (r.score >= floor) {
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
          best.belowFloor = best.score < floor;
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
          scoreText: scoreText(metric, result.score),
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
      floorText: level === "target" ? `tamanho alvo de ${opts.targetMB} MB` : metric === "VMAF" ? `qualidade mínima VMAF ${conf.vmaf}` : `até ${conf.ssimMargin.toString().replace(".", ",")} abaixo da melhor nota de SSIM`,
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
        ? `Não chegou ao VMAF ${conf.vmaf} nem com a compressão mais leve testada.`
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
