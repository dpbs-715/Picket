import assert from 'node:assert/strict';

// Runs in the browser so computed color(srgb), alpha and CSS transitions are sampled together.
async function readProgressButton(theme, glass) {
  const deadline = performance.now() + 4000;
  let button, workbench;
  do {
    await new Promise(requestAnimationFrame);
    workbench = document.querySelector('.workbench');
    button = workbench?.querySelector('.resume-running > .action-split-main');
  } while (performance.now() < deadline && (!button
    || document.documentElement.dataset.theme !== theme
    || workbench.hasAttribute('data-liquid-glass') !== glass));
  if (!button || document.documentElement.dataset.theme !== theme || workbench.hasAttribute('data-liquid-glass') !== glass) {
    throw new Error('View Progress did not load with the requested appearance');
  }
  await Promise.allSettled(button.getAnimations().map((animation) => animation.finished));
  const rect = button.getBoundingClientRect();
  const style = getComputedStyle(button);
  const canvasStyle = getComputedStyle(workbench);
  const buttonFill = style.backgroundColor;
  const color = style.color;
  const context = new OffscreenCanvas(1, 1).getContext('2d');
  const paint = (...colors) => {
    context.clearRect(0, 0, 1, 1);
    for (const fill of colors) {
      context.fillStyle = fill;
      context.fillRect(0, 0, 1, 1);
    }
    return [...context.getImageData(0, 0, 1, 1).data];
  };
  const luminance = (rgb) => rgb.slice(0, 3).map((value) => value / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  // Use the least opaque end of the workbench glass over a contrasting desktop.
  const backdrop = canvasStyle.backgroundImage === 'none'
    ? canvasStyle.backgroundColor : canvasStyle.getPropertyValue('--workbench-glass-bottom').trim();
  const background = luminance(paint(theme === 'dark' ? 'white' : 'black', backdrop,
    getComputedStyle(button.parentElement).backgroundColor, buttonFill));
  const foreground = luminance(paint(color));
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
    hovered: button.matches(':hover'),
    glassVisible: canvasStyle.backgroundImage !== 'none',
    color,
    fillOpacity: paint(buttonFill)[3] / 255,
    contrast: (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05),
  };
}

export async function verifyProgressButton({ send, evaluate, navigate, capture }) {
  let cases = 0;
  const feature = (name, value) => ({ name, value });
  for (const [mode, height] of [['full', 480], ['compact', 86]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height, deviceScaleFactor: 1, mobile: false });
    for (const theme of ['dark', 'light']) {
      for (const appearance of ['glass', 'solid', 'reduced-transparency']) {
        const glass = appearance !== 'solid';
        await send('Emulation.setEmulatedMedia', { features: [
          feature('prefers-color-scheme', theme),
          feature('prefers-reduced-motion', 'no-preference'),
          feature('prefers-reduced-transparency', appearance === 'reduced-transparency' ? 'reduce' : 'no-preference'),
        ] });
        await navigate(`scenario=running${mode === 'compact' ? '&compact=1' : ''}${glass ? '&liquid-glass' : ''}`);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        const read = () => evaluate(`(${readProgressButton.toString()})(${JSON.stringify(theme)}, ${glass})`);
        const idle = await read();
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: idle.x, y: idle.y });
        const hover = await read();
        assert(idle.glassVisible === (appearance === 'glass')
          && hover.hovered && hover.fillOpacity > idle.fillOpacity && hover.fillOpacity < 0.25
          && hover.color === idle.color && Math.abs(hover.y - idle.y) < 0.5
          && Math.abs(hover.x - idle.x) < 0.5 && idle.contrast >= 4.5 && hover.contrast >= 4.5,
        `View Progress hover must keep readable text and a subtle tint in ${mode}/${theme}/${appearance}: ${JSON.stringify({ idle, hover })}`);
        await capture?.(`progress-hover-${mode}-${theme}-${appearance}.png`);
        cases += 1;
      }
    }
  }
  await send('Emulation.setEmulatedMedia', { features: [feature('prefers-reduced-motion', 'no-preference')] });
  return cases;
}
