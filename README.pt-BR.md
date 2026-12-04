# KizamuBeam

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/kizamubeam-logo-dark.png">
    <img src="docs/brand/kizamubeam-logo.png" alt="KizamuBeam" width="520">
  </picture>
</p>

<p align="center">
  <b>Desenhe, grave, corte. Software de laser gratuito para macOS, Windows e Linux.</b>
</p>

<p align="center">
  <a href="https://github.com/KizamuBeam/kizamubeam/releases"><b>Baixar</b></a> ·
  <a href="https://kizamubeam.github.io/kizamubeam/pt/">Site</a> ·
  <a href="https://kizamubeam.github.io/kizamubeam/docs/">Manual (em inglês)</a> ·
  <a href="docs/features.md">Todos os recursos (em inglês)</a> ·
  <a href="https://discord.gg/SSr8VHh7EJ">Discord</a> ·
  <a href="https://www.youtube.com/@KizamuBeam">YouTube</a> ·
  <a href="https://www.reddit.com/r/KizamuBeam/">Reddit</a> ·
  <a href="README.md">English</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.it.md">Italiano</a>
</p>

O KizamuBeam leva você da primeira ideia à peça pronta em um só aplicativo: desenhe e escreva direto na área de trabalho, transforme fotos em gravações, gere caixas, engrenagens e modelos de encaixe, confira tudo em 3D e mande o trabalho direto para o seu laser. Se você já usou o LightBurn, vai se sentir em casa logo de cara.

É código aberto (GPL-3.0), gratuito e não precisa de conta nem de chave de licença.

<p align="center">
  <img src="docs/screenshots/design-en.png" alt="Janela principal do KizamuBeam com um jogo de porta-copos e uma placa de madeira na área de trabalho, camadas à direita" width="900">
</p>

## Baixar

| Sistema | Arquivo |
|---|---|
| **macOS** (Apple Silicon e Intel) | `KizamuBeam_…_universal.dmg` |
| **Windows** (64 bits) | `KizamuBeam_…_x64-setup.exe` |
| **Linux** (64 bits) | `KizamuBeam_…_amd64.AppImage`, `.deb` ou `.rpm` |

Baixe a versão mais recente na [página de releases](https://github.com/KizamuBeam/kizamubeam/releases) ou no [site](https://kizamubeam.github.io/kizamubeam/pt/#download). Versão atual: **2.9.18** (estável). Depois de instalado, o KizamuBeam se mantém atualizado sozinho (Ajuda → Procurar atualizações).

> **Primeira vez no macOS:** se o macOS disser que não é possível verificar o app, abra Ajustes do Sistema → Privacidade e Segurança e clique em “Abrir Mesmo Assim”.

## O que dá para fazer com ele

### Desenhe direto no app
Linhas, curvas, formas e texto com qualquer fonte, incluindo todas as Google Fonts com um clique. Combine formas, crie contornos deslocados (offset), edite nós (em vários objetos ao mesmo tempo), simplifique e suavize caminhos, curve texto ao longo de um caminho, arredonde cantos. Encaixe magnético (snap), alinhamento, matrizes e aninhamento automático deixam tudo organizado, e cada resultado continua sendo uma curva limpa e editável. Uma biblioteca com **400 motivos e elementos de design prontos** ajuda você a começar.

### Traga a sua arte
Abra arquivos SVG, DXF, PDF e Illustrator, projetos do LightBurn (`.lbrn2`) e todos os formatos de imagem comuns. Fotos ganham efeitos de pontilhado (dithering), retícula de jornal e esboço, remoção de fundo, recorte e máscaras, e podem ser vetorizadas, incluindo linhas de centro para gravação em traço único.

### Gere peças em vez de desenhá-las
Digite as medidas e receba as peças prontas: **caixas com encaixe tipo dedo (finger joint), gavetas, divisórias, prateleiras, engrenagens, cremalheiras, polias, cames e dobradiças de tampa**. Juntas, ranhuras e dobradiças flexíveis (living hinges) podem ser adicionadas a qualquer forma. Transforme modelos 3D (STL/OBJ) em modelos de camadas, de nervuras ou de discos feitos de peças planas. Dê um clique duplo em uma peça depois para alterá-la, e tudo é recalculado.

<p align="center">
  <img src="docs/screenshots/box-3d-en.png" alt="Caixa de ferramentas com os geradores à esquerda e uma caixa com encaixe tipo dedo e uma raposa gravada, mostrada montada na vista 3D" width="900">
</p>

### Veja antes de queimar
A **vista 3D** monta as peças exatamente como elas serão encaixadas, com material, textura e gravações, e mostra se alguma coisa colide. A **verificação do design** encontra formas abertas, detalhes muito pequenos e problemas de encaixe antes de você começar. A **prévia** reproduz o trabalho com uma estimativa de tempo precisa.

<p align="center">
  <img src="docs/screenshots/preview-en.png" alt="Prévia do trabalho com barra de reprodução, tempo estimado e distância de corte" width="900">
</p>

### Opere o seu laser
Funciona com **FluidNC, GRBL, grblHAL, Marlin e Smoothieware**, por USB ou Wi-Fi. Um assistente de configuração detecta a sua controladora, confere as configurações dela e roda um primeiro trabalho de teste. Faça o enquadramento, inicie, pause, ajuste a potência e a velocidade durante a gravação e comece de qualquer ponto do trabalho. Antes de cada trabalho, o KizamuBeam confere se tudo cabe na mesa. Há suporte para eixo rotativo, eixo Z motorizado e assistência de ar (air assist).

### Acerte as configurações
Uma biblioteca de materiais guarda configurações já testadas. Testes de material, testes de foco e uma calibração de encaixe ajudam você a encontrá-las, e um teste pode ser avaliado direto de uma foto. Por camada: várias passadas, subcamadas, pontes (tabs), compensação de kerf, perfuração, entradas (lead-ins) e rampas de potência.

### Produza em série
Modelos com parâmetros, texto variável e números de série a partir de CSV, QR codes e códigos de barras, projetos com várias páginas, gabaritos para lotes de peças em branco, **Print and Cut** com marcas de registro e uma câmera para posicionar os desenhos direto na peça.

### Deixe do seu jeito
Janelas encaixáveis e barras de ferramentas personalizáveis, tema claro e escuro, inglês, alemão e italiano. A Caixa de ferramentas reúne todos os geradores e ferramentas especiais em um só lugar. Extensões acrescentam predefinições de dispositivos, modelos, materiais e motivos. Configurações, dispositivos e bibliotecas podem ser salvos em backup ou transferidos como arquivo, ou sincronizados entre computadores por uma pasta sua (iCloud, Dropbox, Nextcloud). Agentes de IA como o Claude Code ou o Codex podem trabalhar com o seu projeto pelo servidor MCP embutido, com o nível de acesso que você escolher.

**→ [A lista completa de recursos (em inglês)](docs/features.md)**

## Compile você mesmo

Você precisa do Node.js 20+ e do Rust (stable); no Linux, também dos [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run tauri dev      # app desktop com recarga automática
npm run tauri build    # instalador para o seu sistema
```

Releases, atualizações, traduções e a estrutura do código estão descritos no [guia do desenvolvedor](docs/development.md). Contribuições são bem-vindas, veja o [CONTRIBUTING.md](CONTRIBUTING.md); para traduzir o KizamuBeam para o seu idioma, veja o [TRANSLATION.md](TRANSLATION.md).

## Comunidade

Dúvidas, ideias ou algo que você fez com o KizamuBeam? Participe no [Discord](https://discord.gg/SSr8VHh7EJ) ou no [r/KizamuBeam](https://www.reddit.com/r/KizamuBeam/), e veja vídeos no nosso [canal do YouTube](https://www.youtube.com/@KizamuBeam). Bugs e pedidos de recursos ficam melhor como [issues no GitHub](https://github.com/KizamuBeam/kizamubeam/issues).

## Colaboradores

Agradecemos a estas pessoas incríveis ([legenda dos emojis](https://allcontributors.org/docs/en/emoji-key)). Código, traduções, testes em máquinas de verdade, relatos de bugs e ideias, tudo conta. Veja no [CONTRIBUTING.md](CONTRIBUTING.md#credits) como ser incluído.

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/negurvulkan"><img src="https://avatars.githubusercontent.com/u/61453878?v=4?s=80" width="80px;" alt="Hanjo Winter"/><br /><sub><b>Hanjo Winter</b></sub></a><br /><a href="#projectManagement-negurvulkan" title="Project Management">📆</a> <a href="#maintenance-negurvulkan" title="Maintenance">🚧</a> <a href="https://github.com/KizamuBeam/kizamubeam/commits?author=negurvulkan" title="Code">💻</a> <a href="https://github.com/KizamuBeam/kizamubeam/commits?author=negurvulkan" title="Documentation">📖</a> <a href="#design-negurvulkan" title="Design">🎨</a> <a href="#ideas-negurvulkan" title="Ideas, Planning, & Feedback">🤔</a> <a href="https://github.com/KizamuBeam/kizamubeam/commits?author=negurvulkan" title="Tests">⚠️</a> <a href="#translation-negurvulkan" title="Translation">🌍</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/liquid-light"><img src="https://avatars.githubusercontent.com/u/21311036?v=4?s=80" width="80px;" alt="liquid-light"/><br /><sub><b>liquid-light</b></sub></a><br /><a href="https://github.com/KizamuBeam/kizamubeam/commits?author=liquid-light" title="Code">💻</a> <a href="#ideas-liquid-light" title="Ideas, Planning, & Feedback">🤔</a> <a href="https://github.com/KizamuBeam/kizamubeam/issues?q=author%3Aliquid-light" title="Bug reports">🐛</a> <a href="https://github.com/KizamuBeam/kizamubeam/commits?author=liquid-light" title="Tests">⚠️</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/SimoCassan"><img src="https://avatars.githubusercontent.com/u/96295007?v=4?s=80" width="80px;" alt="SimoCassan"/><br /><sub><b>SimoCassan</b></sub></a><br /><a href="#translation-SimoCassan" title="Translation">🌍</a> <a href="https://github.com/KizamuBeam/kizamubeam/commits?author=SimoCassan" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/Asiak3"><img src="https://avatars.githubusercontent.com/u/71585581?v=4?s=80" width="80px;" alt="Asiak C."/><br /><sub><b>Asiak C.</b></sub></a><br /><a href="https://github.com/KizamuBeam/kizamubeam/commits?author=Asiak3" title="Code">💻</a> <a href="#ideas-Asiak3" title="Ideas, Planning, & Feedback">🤔</a> <a href="https://github.com/KizamuBeam/kizamubeam/issues?q=author%3AAsiak3" title="Bug reports">🐛</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/Pietrogramma"><img src="https://avatars.githubusercontent.com/u/11855652?v=4?s=80" width="80px;" alt="Pietrogramma"/><br /><sub><b>Pietrogramma</b></sub></a><br /><a href="#translation-Pietrogramma" title="Translation">🌍</a> <a href="https://github.com/KizamuBeam/kizamubeam/commits?author=Pietrogramma" title="Code">💻</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

## Licença

O KizamuBeam é software livre sob a [GNU General Public License v3.0 ou posterior](LICENSE). Feito com Tauri 2, TypeScript e Rust. “Kizamu” (刻む) é japonês para entalhar, gravar, cortar com precisão.

Copyright © 2026 [Hanjo Winter](https://github.com/negurvulkan). Desenvolvido com a ajuda do [Claude Code](https://claude.com/claude-code).

## Marcas registradas

LightBurn é uma marca registrada da LightBurn Software, LLC. O KizamuBeam é um projeto independente e não é afiliado nem endossado pela LightBurn Software.
