# SmartRender

Conversor de vídeo que **mede** GPU e CPU no seu próprio vídeo e escolhe a melhor forma de processar:
só GPU, só CPU, ou as duas ao mesmo tempo — e explica o porquê.

## Como rodar

Requisitos: Node.js 20+ e FFmpeg no PATH (`winget install Gyan.FFmpeg`).

```bash
npm install
npm start
```

## Gerar o instalador (Windows)

Requisito extra: [Inno Setup 6](https://jrsoftware.org/isinfo.php).

```bash
npm run installer
```

O instalador sai em `dist/SmartRender-Setup-0.6.0.exe`. Ele instala só para o usuário atual (sem pedir senha de
administrador), cria atalhos e desinstalador, e avisa no final se o FFmpeg não estiver instalado.
O FFmpeg não vai embutido: ocuparia mais de 400 MB e exigiria cumprir a licença GPL ao distribuir.

## Como funciona

1. **Hardware** (`src/hardware.js`): identifica CPU e GPUs e testa de verdade cada codificador
   (x264, x265, SVT-AV1, Quick Sync, NVENC, AMF) com 5 quadros sintéticos.
2. **Vídeo** (`src/probe.js`): lê formato, bit depth e subamostragem de cor, e testa se a GPU consegue
   decodificar o arquivo (vídeos 10-bit 4:2:2 de câmera geralmente não conseguem).
3. **Mini-benchmark** (`src/benchmark.js`): codifica 5 s do meio do vídeo (começando num quadro-chave)
   com cada opção, mede a velocidade em regime, o custo fixo de inicialização, a qualidade (SSIM) e o tamanho.
   Também roda GPU e CPU ao mesmo tempo para medir o ganho real do modo híbrido.
4. **Recomendação** (`src/recommend.js`): dá uma nota por objetivo (rápido / qualidade / arquivo menor)
   e gera as explicações. O híbrido só é sugerido se for pelo menos 15% mais rápido.
5. **Conversão** (`src/convert.js`): converte com progresso, tempo restante e cancelamento.
   No modo híbrido, divide o vídeo proporcionalmente à velocidade de cada um, codifica as duas partes
   em paralelo e junta tudo sem recodificar.

## Juntar vídeos (`src/join.js`)

Na aba **🔗 Juntar vídeos**, escolha ou arraste vários vídeos, ordene com ↑ ↓ e clique em **Planejar a junção**:

- **Mesmo formato** (codec, resolução, quadros por segundo, cor e áudio): os arquivos são emendados direto,
  sem recodificar. É quase instantâneo e não perde qualidade.
- **Formatos diferentes**: todos são ajustados para a resolução e a taxa de quadros do primeiro vídeo
  (com tarjas pretas quando a proporção muda, por exemplo um vídeo vertical no meio de horizontais).
  Os vídeos sem áudio ganham silêncio. O mesmo teste de 5 s escolhe entre GPU e CPU, medindo no vídeo mais longo.

## Onde processar e salvar (`src/paths.js`, `src/settings.js`)

A seção **📁 Onde processar e salvar** define duas pastas, guardadas em `%APPDATA%\smartrender\settings.json`:

- **Arquivos temporários**: onde ficam os trechos do teste de 5 s e as partes do modo híbrido.
  Padrão: a pasta temporária do Windows.
- **Vídeos prontos**: pasta fixa para salvar, ou (padrão) ao lado do vídeo original.

O app mostra o espaço livre de cada disco e, se o disco da pasta de trabalho estiver apertado e houver outro
com bem mais folga, oferece **"Usar D:\SmartRender para tudo"**. Antes de converter ou juntar, confere se há
espaço suficiente. Pastas temporárias que tenham ficado presas (arquivo travado pelo antivírus, por exemplo)
são apagadas na próxima abertura do app.

## Comprimir (`src/compress.js`)

Na aba **🗜️ Comprimir**, o app procura **o menor arquivo que ainda mantém uma qualidade mínima garantida**:

1. Escolhe os codificadores mais eficientes da máquina: AV1 na CPU (SVT-AV1, ou x265 se não houver) e AV1/H.265 na GPU.
2. Para cada um, faz uma **busca binária** no trecho de teste: comprime cada vez mais até a nota de qualidade
   chegar no limite do nível escolhido. Em vídeos de 1 minuto ou mais, o trecho de teste são **4 trechos de 3 s
   espalhados pelo vídeo** (a 15%, 38%, 62% e 85%); em vídeos curtos, 5 s do meio.
3. Recomenda o menor arquivo, a menos que outro seja 3× mais rápido e no máximo 15% maior.

| Nível | Qualidade mínima | Áudio |
|---|---|---|
| Máxima compressão | VMAF 88 ("boa") | AAC 96 kb/s |
| Equilibrado | VMAF 94 ("muito boa") | AAC 128 kb/s |
| Reunião / tela | VMAF 93 na média **e 88 nos 5% piores quadros** | AAC 96 kb/s |
| Tamanho alvo (MB) | a melhor possível no tamanho pedido | AAC 96 kb/s |

**Reunião / tela** é para gravações do Teams, Zoom, Meet, OBS e aulas, em que o importante é o texto pequeno
(código, tabelas, slides). O app sugere esse nível sozinho quando o nome do arquivo parece de reunião ou gravação
de tela. Ele existe porque a média do VMAF esconde os piores momentos (troca de tela, rolagem). Numa gravação
real do Teams de 31 min (2,2 GB), a "Máxima compressão" testada só no meio do vídeo deu 35 MB, mas com o texto
de uma tabela ilegível em outras partes. Medindo trecho a trecho, a tabela fica ilegível abaixo de ~VMAF 86 e
legível acima de 90. No mesmo vídeo, o nível "Reunião / tela" analisou em 64 s, escolheu AV1 na CPU e gerou
**44,8 MB** (estimativa: 59,7 MB), com VMAF entre 94,1 e 94,7 e de 92,5 a 93,5 nos piores momentos, com o texto
legível em todos os trechos conferidos.

A nota é o **VMAF** (métrica da Netflix que imita a percepção humana). O SSIM, usado na conversão, reprova vídeos
de câmera com grão que estão ótimos; ele só é usado se o FFmpeg não tiver o `libvmaf`, e então com um limite
relativo ao próprio vídeo. Também dá para **reduzir a resolução** (só para menos que a original).

Nos testes, o tamanho estimado acertou com menos de 3% de diferença, e a qualidade medida no vídeo inteiro ficou
acima do mínimo prometido.

## Testes automáticos

```bash
npm test
```

São 17 testes (`test/`): regras de recomendação, pastas, modo portátil e, com FFmpeg de verdade e vídeos gerados na
hora, detecção de hardware, benchmark, conversão, cancelamento, junção e compressão. Não dependem de GPU: passam
numa máquina só com CPU e numa com GPU. O GitHub Actions roda os testes no Windows e no Linux a cada envio.

## Funcionar sem usar o disco C: (`src/datadir.js`, `src/system.js`)

Para máquinas com o C: pequeno ou cheio, tudo pode ficar em outra unidade:

| O que | Como tirar do C: |
|---|---|
| O programa | O instalador pergunta a pasta e sugere o disco com mais espaço quando o C: tem menos de 10 GB livres |
| Preferências, cache do navegador interno e logs | **Modo portátil**: no instalador (opção marcada quando a pasta não é no C:) ou em "Dados do app → Mover…". Fica tudo em `<pasta>\dados` |
| Temporários do processamento | "Arquivos temporários" (também vira o TEMP do FFmpeg e do PowerShell) |
| Vídeos prontos | "Vídeos prontos" |
| FFmpeg | "FFmpeg → Alterar…", ou copie `ffmpeg.exe` e `ffprobe.exe` para `<programa>\ffmpeg` |

O modo portátil é ligado por um arquivo `pasta-de-dados.txt` ao lado do executável (vazio = `<programa>\dados`;
com um caminho dentro = aquela pasta). Ao ligar, as preferências são copiadas e o cache antigo em `%APPDATA%` é apagado.

O painel **"O que o SmartRender usa no disco C:"** lista cada item e onde está.

**Memória virtual:** o arquivo de paginação do Windows (`pagefile.sys`) fica no C: e o app não pode movê-lo.
Quando sobra pouca memória virtual (menos de 3 GB), os codificadores de CPU passam a usar configurações mais
econômicas (menos threads e lookahead menor) e a seção de pastas mostra um aviso com o passo a passo para
mover o arquivo de paginação para outro disco. A memória é lida pela API `GlobalMemoryStatusEx` e o hardware
pelo registro, sem WMI, que pode travar em máquinas com problemas.

## Vídeos nunca ficam "pela metade" com cara de prontos

- Enquanto é gerado, o vídeo se chama `<nome>.mp4.parcial`. Só quando o FFmpeg termina com sucesso ele é
  renomeado para `<nome>.mp4`. Se o processo for interrompido (app fechado à força, queda de energia),
  o que sobra tem a extensão `.parcial` e pode ser apagado.
- Ao cancelar ou dar erro, o arquivo parcial é apagado.
- Fechar a janela durante uma conversão mostra um aviso: **Continuar convertendo** ou **Cancelar e fechar**.

## Limitações conhecidas

- A estimativa de tempo do modo híbrido é menos precisa que a das outras opções
  (a janela em que GPU e CPU rodam juntas no teste de 5 s é curta).
- Modo híbrido ainda não disponível para AV1.
- Funciona no Windows 10 e 11 (64 bits). O Electron 38 não roda no Windows 7/8.
- A versão em Rust (Tauri) está na raiz deste repositório e ainda não tem a junção de vídeos.
