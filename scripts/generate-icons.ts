import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const TMP = join(ROOT, '.tmp_icons');
const ASSETS = join(ROOT, 'assets', 'images');
const RES = join(ROOT, 'android', 'app', 'src', 'main', 'res');

mkdirSync(TMP, { recursive: true });
mkdirSync(ASSETS, { recursive: true });

function renderBackgroundMaster(outPath: string) {
  execFileSync('magick', [
    '-size',
    '1024x1024',
    'radial-gradient:#455A64-#263238',
    '-define',
    'png:color-type=6',
    outPath,
  ]);
}

function renderEmblemMaster(outPath: string, secondaryColor: string, ringOpacity: number) {
  const drawCommands = [
    // Soft outer network sync arc/circle inside adaptive safe zone
    `stroke rgba(255,255,255,${ringOpacity}) stroke-width 18 fill none circle 512,512 512,236`,
    // Top right-pointing rounded chevron bar (pure white)
    `stroke #FFFFFF stroke-width 58 stroke-linecap round stroke-linejoin round fill none polyline 330,432 634,432 560,356`,
    // Bottom left-pointing rounded chevron bar
    `stroke ${secondaryColor} stroke-width 58 stroke-linecap round stroke-linejoin round fill none polyline 694,592 390,592 464,668`,
    // Central sync node dot
    `stroke none fill #FFFFFF circle 512,512 512,486`,
  ].join(' ');

  execFileSync('magick', [
    '-size',
    '1024x1024',
    'xc:none',
    '-draw',
    drawCommands,
    '-define',
    'png:color-type=6',
    outPath,
  ]);
}

function renderCompositeIcon(
  bgMaster: string,
  fgMaster: string,
  maskType: 'squircle' | 'circle' | 'full',
  outPath: string
) {
  if (maskType === 'full') {
    execFileSync('magick', [bgMaster, fgMaster, '-composite', outPath]);
    return;
  }

  const maskFile = join(TMP, `mask_${maskType}.png`);
  const maskDraw =
    maskType === 'squircle'
      ? 'fill #FFFFFF roundrectangle 0,0 1023,1023 224,224'
      : 'fill #FFFFFF circle 512,512 512,0';

  execFileSync('magick', ['-size', '1024x1024', 'xc:none', '-draw', maskDraw, maskFile]);
  execFileSync('magick', [
    bgMaster,
    fgMaster,
    '-composite',
    maskFile,
    '-compose',
    'DstIn',
    '-composite',
    outPath,
  ]);
}

function resizeOutput(srcPath: string, outPath: string, size: number) {
  const args = [srcPath, '-resize', `${size}x${size}`];
  if (outPath.endsWith('.webp')) {
    args.push('-define', 'webp:lossless=true');
  }
  args.push(outPath);
  execFileSync('magick', args);
}

const bgMaster = join(TMP, 'bg_1024.png');
const fgMaster = join(TMP, 'fg_1024.png');
const monoMaster = join(TMP, 'mono_1024.png');
const fullSquareMaster = join(TMP, 'square_1024.png');
const fullRoundMaster = join(TMP, 'round_1024.png');

renderBackgroundMaster(bgMaster);
renderEmblemMaster(fgMaster, '#DEE4E7', 0.22);
renderEmblemMaster(monoMaster, '#FFFFFF', 0.45);
renderCompositeIcon(bgMaster, fgMaster, 'squircle', fullSquareMaster);
renderCompositeIcon(bgMaster, fgMaster, 'circle', fullRoundMaster);

// 1. Expo / Web assets
resizeOutput(fullSquareMaster, join(ASSETS, 'icon.png'), 1024);
resizeOutput(bgMaster, join(ASSETS, 'android-icon-background.png'), 512);
resizeOutput(fgMaster, join(ASSETS, 'android-icon-foreground.png'), 512);
resizeOutput(monoMaster, join(ASSETS, 'android-icon-monochrome.png'), 512);
resizeOutput(fgMaster, join(ASSETS, 'splash-icon.png'), 512);
resizeOutput(fullSquareMaster, join(ASSETS, 'favicon.png'), 48);

// 2. Android mipmaps + splash drawables
const densities: Array<{ dir: string; launcher: number; adaptive: number; splash: number }> = [
  { dir: 'mdpi', launcher: 48, adaptive: 108, splash: 288 },
  { dir: 'hdpi', launcher: 72, adaptive: 162, splash: 432 },
  { dir: 'xhdpi', launcher: 96, adaptive: 216, splash: 576 },
  { dir: 'xxhdpi', launcher: 144, adaptive: 324, splash: 864 },
  { dir: 'xxxhdpi', launcher: 192, adaptive: 432, splash: 1152 },
];

for (const d of densities) {
  const mipDir = join(RES, `mipmap-${d.dir}`);
  const drawDir = join(RES, `drawable-${d.dir}`);
  mkdirSync(mipDir, { recursive: true });
  mkdirSync(drawDir, { recursive: true });

  resizeOutput(fullSquareMaster, join(mipDir, 'ic_launcher.webp'), d.launcher);
  resizeOutput(fullRoundMaster, join(mipDir, 'ic_launcher_round.webp'), d.launcher);
  resizeOutput(bgMaster, join(mipDir, 'ic_launcher_background.webp'), d.adaptive);
  resizeOutput(fgMaster, join(mipDir, 'ic_launcher_foreground.webp'), d.adaptive);
  resizeOutput(monoMaster, join(mipDir, 'ic_launcher_monochrome.webp'), d.adaptive);
  resizeOutput(fgMaster, join(drawDir, 'splashscreen_logo.png'), d.splash);
}

rmSync(TMP, { recursive: true, force: true });
console.log('[generate-icons] Rendered crisp geometric RSync icons cleanly.');
