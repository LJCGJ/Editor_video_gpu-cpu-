# SmartRender

[![Testes](https://github.com/LJCGJ/Editor_video_gpu-cpu-/actions/workflows/ci.yml/badge.svg)](https://github.com/LJCGJ/Editor_video_gpu-cpu-/actions/workflows/ci.yml)

Conversor de vídeo que **mede** GPU e CPU no seu próprio vídeo e escolhe a melhor forma de processar:
só GPU, só CPU, ou as duas ao mesmo tempo, e explica o porquê. Nada é fixo para uma placa de vídeo:
em cada computador ele detecta o que existe (NVIDIA, AMD, Intel ou só a CPU) e mede tudo na hora.

- 🎬 **Converter um vídeo**: testa cada opção num trecho de 5 s e recomenda a melhor para o seu objetivo.
- 🔗 **Juntar vídeos**: emenda vários vídeos em um só. Se tiverem o mesmo formato, é instantâneo e sem perda;
  se não, padroniza resolução e taxa de quadros e escolhe GPU ou CPU para recodificar.
- 🗜️ **Comprimir**: encontra o **menor arquivo que mantém uma qualidade mínima garantida** (medida com VMAF),
  testando AV1 e H.265 na CPU e na GPU em trechos espalhados pelo vídeo. Tem um nível **Reunião / tela** para
  gravações do Teams, Zoom e aulas, que mantém legível o texto pequeno (código, tabelas, slides). Também aceita um
  tamanho alvo (ex.: "quero 500 MB") e reduzir a resolução.
- 📁 **Onde processar e salvar**: escolha em qual disco ficam os arquivos temporários e os vídeos prontos.
  Se o C: estiver cheio, o app sugere outro disco com um clique e confere o espaço antes de começar.
- 💾 **Funciona sem usar o C:**: instale em outro disco e ligue o **modo portátil** para que preferências,
  cache, logs, temporários, vídeos e até o FFmpeg fiquem fora do C:. O painel "O que usa o C:" mostra o que falta,
  e o app avisa (e se adapta) quando a memória virtual do Windows está baixa.

## ⬇️ Download

Baixe o instalador **`SmartRender-Setup-0.6.0.exe`** na página de
[**Releases**](https://github.com/LJCGJ/Editor_video_gpu-cpu-/releases/latest).

- Instala só para o seu usuário, sem pedir senha de administrador.
- O instalador não tem assinatura digital, então o Windows pode mostrar *"O Windows protegeu o computador"*.
  Clique em **Mais informações → Executar assim mesmo**.
- Precisa do **FFmpeg** instalado: `winget install Gyan.FFmpeg`. O instalador avisa se não encontrar.

## 💻 Sistemas compatíveis

| Sistema | Compatível? | Observação |
|---|---|---|
| **Windows 11** (64 bits) | ✅ Sim | Recomendado |
| **Windows 10** (64 bits) | ✅ Sim | |
| Windows 11 em ARM (Snapdragon) | ⚠️ Não testado | Roda por emulação x64; sem aceleração Quick Sync/NVENC/AMF |
| Windows 8.1 / 8 / 7 | ❌ Não | O Electron (versão do instalador) e o Tauri exigem Windows 10 ou mais novo. O instalador recusa a instalação nessas versões. |
| Windows 32 bits | ❌ Não | |
| Linux | ⚠️ Só com CPU | O núcleo (análise, conversão, junção, compressão) passa nos testes automáticos no Ubuntu, sem aceleração por GPU. Ainda não há instalador para Linux. |
| macOS | ❌ Não, por enquanto | |

### Placas de vídeo (aceleração por GPU)

O app detecta sozinho o que funciona no seu computador. Sem GPU compatível, tudo é feito pela CPU.

| Fabricante | Tecnologia | H.264 | H.265 / HEVC | AV1 |
|---|---|---|---|---|
| **Intel** (gráficos integrados ou Arc) | Quick Sync | 2ª geração Core em diante | 6ª geração Core em diante | Arc e Core Ultra |
| **NVIDIA** GeForce / RTX | NVENC | GTX 600 em diante | GTX 900 em diante | RTX 40 em diante |
| **AMD** Radeon | AMF | RX 400 em diante | RX 400 em diante | RX 7000 em diante |

Requisitos mínimos sugeridos: processador de 4 núcleos, 8 GB de RAM e drivers de vídeo atualizados.

## 🧪 Onde já foi testado

Sendo honesto sobre o que foi verificado de verdade e o que só está implementado:

| Hardware | Sistema | Situação | Como foi testado |
|---|---|---|---|
| **Intel Iris Xe** (Core i7 de 11ª geração), Quick Sync | Windows 11 | ✅ Testado | Uso real e testes automáticos: H.264/H.265 na GPU, AV1 e x264/x265 na CPU, modo híbrido, junção, compressão |
| **Sem GPU** (só CPU) | Windows (máquina do GitHub) | ✅ Testado | [GitHub Actions](https://github.com/LJCGJ/Editor_video_gpu-cpu-/actions/workflows/ci.yml), a cada envio de código |
| **Sem GPU** (só CPU) | Ubuntu Linux (máquina do GitHub) | ✅ Testado | GitHub Actions, a cada envio de código |
| Outras gerações Intel e Intel Arc, Quick Sync | Windows | ⚠️ Implementado, não testado | Mesmo código do Iris Xe; deve funcionar |
| **NVIDIA** GeForce/RTX, NVENC | Windows | ⚠️ Implementado, não testado | O app detecta e mede, mas ainda não rodou numa placa NVIDIA |
| **AMD** Radeon, AMF | Windows | ⚠️ Implementado, não testado | Idem |
| GPU no Linux (VAAPI, NVENC) | Linux | ❌ Ainda não | No Linux o app usa só a CPU; aceleração por GPU no Linux está nos planos |

**Casos reais de compressão** (Intel Iris Xe, Windows 11):

| Vídeo | Original | Nível | Resultado | Qualidade |
|---|---|---|---|---|
| Reunião do Teams com tela compartilhada, 31 min, 1376×728 | 2,2 GB | Máxima compressão (v0.5, H.265 na GPU) | 35 MB | ⚠️ Rostos bons, mas texto pequeno (tabela, terminal) ilegível em trechos. Foi o que motivou o nível "Reunião / tela" |
| O mesmo vídeo | 2,2 GB | Reunião / tela (v0.6, AV1 na CPU) | 44,8 MB em ~14 min | ✅ VMAF ~94,5 e ≥ 92,5 nos piores momentos; texto legível em todos os trechos conferidos |

### 🙋 Quer ajudar a testar no seu computador?

Principalmente se você tem placa **NVIDIA** ou **AMD**:

1. Instale o SmartRender, abra um vídeo seu e clique em **Analisar** na aba "Converter um vídeo".
2. Tire um print da seção **"Seu computador"** e do **resultado da análise**.
3. Abra uma [issue](https://github.com/LJCGJ/Editor_video_gpu-cpu-/issues) com o print, o modelo da placa e se a
   conversão funcionou.

Quem programa também pode rodar os testes automáticos (precisa de Node.js e FFmpeg):

```bash
cd versao-electron
npm install
npm test
```

## As duas versões deste repositório

| Pasta | Tecnologia | Situação |
|---|---|---|
| [`versao-electron/`](versao-electron/) | JavaScript + Node.js + Electron | ✅ Testada de ponta a ponta. **É a que gera o instalador.** |
| Raiz (`src-tauri/` + `ui/`) | **Rust** + Tauri | Conversão, para estudo. Compilada e testada pelo GitHub Actions no Windows e no Linux. Ainda sem junção, compressão e escolha de pastas. |

A interface (`ui/`) é a mesma nas duas versões; só muda a ponte com o backend
(`preload.js` no Electron, `ui/bridge-tauri.js` no Tauri).

---

# Versão Rust + Tauri

> ✅ Este código **compila e passa nos testes** (`cargo test` e `cargo clippy`) no Windows e no Linux, pelo
> [GitHub Actions](https://github.com/LJCGJ/Editor_video_gpu-cpu-/actions/workflows/ci.yml), a cada envio de código.
> Na máquina onde foi escrito ele não compila porque o antivírus corporativo bloqueia os executáveis que o
> `cargo` gera durante a compilação. Se aparecer algum erro de compilação no seu computador, é uma ótima lição:
> leia a mensagem do `rustc` com calma, porque ela costuma dizer exatamente o que corrigir.

---

## 1. Preparar a máquina (Windows)

| O quê | Como instalar | Para quê |
|---|---|---|
| **Rust** | <https://rustup.rs> → `rustup-init.exe` (perfil padrão) | Compilador, `cargo`, `clippy`, `rustfmt` |
| **Ferramentas C++ da Microsoft** | Visual Studio Installer → *Desenvolvimento para desktop com C++* (ou "Build Tools for Visual Studio") | O Rust no Windows usa o linker da Microsoft |
| **WebView2** | Já vem no Windows 11 | Onde a interface é desenhada |
| **Node.js 20+** | <https://nodejs.org> | Só para a CLI do Tauri (`npm run dev`) |
| **FFmpeg** | `winget install Gyan.FFmpeg` | Quem faz o trabalho pesado com o vídeo |

Confira no terminal:

```bash
cargo --version
node --version
ffmpeg -version
```

## 2. Abrir no VS Code

1. **Arquivo → Abrir Pasta…** e escolha esta pasta (`smartrender-tauri`).
2. Aceite instalar as **extensões recomendadas** (rust-analyzer, Tauri, CodeLLDB, TOML).
3. Espere o rust-analyzer terminar de indexar (barra de status, embaixo). Na primeira vez, demora alguns minutos.

## 3. Rodar, testar e gerar o instalador

No terminal do VS Code (**Terminal → Novo Terminal**):

```bash
npm install
npm run dev
```

A primeira compilação leva de 3 a 8 minutos (o Rust compila todas as dependências). As seguintes levam segundos.

Também dá para usar **Terminal → Executar Tarefa…**:

| Tarefa | O que faz |
|---|---|
| Rodar o app (tauri dev) | Compila e abre o app (atalho: `Ctrl+Shift+B`) |
| Rodar os testes (cargo test) | Roda os testes automáticos (não precisa de FFmpeg) |
| Verificar o código (cargo clippy) | Revisor oficial do Rust: aponta código que pode melhorar |
| Gerar instalador (tauri build) | Cria o instalador `.exe` em `src-tauri/target/release/bundle/nsis/` |

**Depurar:** coloque um ponto de parada (clique à esquerda do número da linha num `.rs`) e aperte **F5**.

---

## 4. Guia para aprender Rust com este projeto

### Antes de começar
- **O Livro** (oficial e gratuito): <https://doc.rust-lang.org/book/>. Leia os capítulos 1 a 9 antes de mexer no código.
- **Rustlings** (exercícios pequenos no terminal): <https://rustlings.rust-lang.org>.
- **Rust by Example**: <https://doc.rust-lang.org/rust-by-example/>.

### Ordem sugerida de leitura do código

Do mais simples ao mais avançado:

| # | Arquivo | O que ele faz | Conceitos de Rust que aparecem |
|---|---|---|---|
| 1 | [`ffmpeg.rs`](src-tauri/src/ffmpeg.rs) | Roda o FFmpeg sem abrir janela | `fn`, `Result<T, E>`, `?`, `map_err`, `#[cfg(windows)]`, genéricos (`<S: AsRef<OsStr>>`) |
| 2 | [`encoders.rs`](src-tauri/src/encoders.rs) | Lista de codificadores e parâmetros | `enum`, `struct`, `const`, `match` com guardas (`if`), `#[derive]`, `serde` |
| 3 | [`recommend.rs`](src-tauri/src/recommend.rs) | Dá nota às opções e escreve os motivos | iteradores (`iter`, `filter`, `map`, `fold`), closures, `&mut`, `Option`, testes (`#[test]`) |
| 4 | [`probe.rs`](src-tauri/src/probe.rs) | Lê as informações do vídeo | `serde_json::Value`, `if let`, `let ... else`, `Option` encadeado (`and_then`, `unwrap_or`) |
| 5 | [`hardware.rs`](src-tauri/src/hardware.rs) | Descobre CPU, GPU e codificadores | **threads** (`thread::spawn`, `join`), `move`, referências `'static` |
| 6 | [`benchmark.rs`](src-tauri/src/benchmark.rs) | Teste de 5 segundos | `impl` (métodos), processos com `Stdio::piped`, `BufReader`, leitura linha a linha |
| 7 | [`convert.rs`](src-tauri/src/convert.rs) | Conversão com progresso e cancelamento | `Arc<Mutex<T>>`, `AtomicBool`, `thread::scope`, tempo de vida (`<'a>`) |
| 8 | [`main.rs`](src-tauri/src/main.rs) | Liga tudo ao Tauri | `async fn`, `#[tauri::command]`, estado compartilhado (`State`) |

### Os 3 conceitos que mais vão aparecer

1. **Posse e empréstimo (ownership/borrowing).** Cada valor tem um único dono. `&x` empresta para leitura e
   `&mut x` empresta para alteração. É por isso que em `convert.rs` o progresso compartilhado fica dentro de um
   `Mutex`: várias threads querem alterar o mesmo dado.
2. **Erros sem exceções.** As funções devolvem `Result<Ok, Erro>`, e o `?` repassa o erro para quem chamou.
   Veja `probe::analyze`: cada `?` é um ponto onde a análise pode falhar com uma mensagem amigável.
3. **`Option` em vez de `null`.** Se pode não existir, é `Option<T>` (`Some(valor)` ou `None`). Em `probe.rs`,
   `audio_codec: Option<String>` diz que o vídeo pode não ter áudio, e o compilador obriga você a tratar esse caso.

### Exercícios (do mais fácil ao mais difícil)

1. **Rode os testes** (`cargo test`) e depois quebre um de propósito, por exemplo mudando `"5,0 MB"` para `"5 MB"`
   em `recommend.rs`. Veja como o Rust mostra a diferença.
2. **Mude o tamanho do teste**: em `benchmark.rs`, troque `SAMPLE_SECONDS` de `5.0` para `8.0`. As estimativas
   ficam mais precisas? A análise demora quanto a mais?
3. **Novo objetivo "Equilibrado"**: acrescente `Balanced` ao `enum Goal` em `encoders.rs`. O compilador vai apontar
   todos os `match` que precisam tratar o novo caso, um ótimo jeito de ver o Rust te guiando. Depois, crie o botão
   no `ui/index.html`.
4. **Escreva um teste** em `recommend.rs` provando que, com o objetivo `Size`, a opção de menor arquivo vence.
5. **Novo codificador**: acrescente o `h264_mf` (Media Foundation, que vem no Windows) em `ENCODERS`, com seus
   parâmetros em `tuning`.
6. **Desafio**: guarde os resultados de cada análise num arquivo JSON (`serde_json::to_writer`) e use o histórico
   para pular o benchmark quando o mesmo tipo de vídeo aparecer de novo.

---

## 5. Como o app funciona

1. **Hardware**: identifica CPU e GPUs e testa de verdade cada codificador (x264, x265, SVT-AV1, Quick Sync,
   NVENC, AMF) com 5 quadros sintéticos.
2. **Vídeo**: lê formato, bit depth e subamostragem de cor, e testa se a GPU consegue decodificar o arquivo.
   Vídeos 10-bit 4:2:2 de câmera geralmente não conseguem.
3. **Mini-benchmark**: codifica 5 s do meio do vídeo, começando num quadro-chave, com cada opção. Mede a
   velocidade em regime, o custo fixo de inicialização, a qualidade (SSIM) e o tamanho. Também roda GPU e CPU
   ao mesmo tempo para medir o ganho real do modo híbrido.
4. **Recomendação**: dá uma nota por objetivo (rápido, qualidade ou arquivo menor) e gera as explicações.
   O híbrido só é sugerido se for pelo menos 15% mais rápido.
5. **Conversão**: mostra progresso, tempo restante e permite cancelar. No modo híbrido, divide o vídeo
   proporcionalmente à velocidade de cada um, codifica as duas partes em paralelo e junta tudo sem recodificar.

## Problemas comuns

| Erro | Solução |
|---|---|
| `linker 'link.exe' not found` | Instale as ferramentas C++ (passo 1) e reabra o VS Code |
| `Acesso negado (os error 5)` ao compilar | Antivírus bloqueando. Peça uma exclusão para esta pasta e para `%USERPROFILE%\.cargo` |
| "FFmpeg não encontrado" no app | `winget install Gyan.FFmpeg` e reabra o terminal |
| rust-analyzer reclama de `clippy` | Rode `rustup component add clippy` |

O `Cargo.toml` fixa `idna_adapter = "=1.1.0"` para contornar o antivírus da máquina original. Em outras
máquinas, essa linha é opcional e pode ser removida.
# Editor_video_gpu-cpu-
