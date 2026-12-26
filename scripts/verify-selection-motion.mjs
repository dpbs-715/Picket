// Executed inside the fixture. Seek actual browser animations rather than racing the frame clock.
async function checkViewSwitch(reduced) {
  const frame = () => new Promise(requestAnimationFrame);
  const deadline = performance.now() + 4000;
  const find = (selector) => document.querySelector(selector);
  while (!find('[data-main-view="run"]') && performance.now() < deadline) await frame();
  await document.fonts.ready;
  // Wait for the post-font layout and its ResizeObserver delivery before sampling.
  await frame();
  await frame();
  const git = find('[data-main-view="git"]');
  const run = find('[data-main-view="run"]');
  const indicator = find('.main-view-switch [data-slot="toggle-group-indicator"]');
  const prompt = find('.prompt-textarea');
  const draft = prompt.value;
  const verify = (condition, message) => { if (!condition) throw new Error(message); };
  const rect = (element) => element.getBoundingClientRect();
  const aligned = (a, b) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.width - b.width) < 0.5;
  const start = rect(git);
  const end = rect(run);
  verify(!indicator.hidden && !indicator.getAnimations().length && aligned(rect(indicator), start),
    `Git should start selected without an entrance: ${JSON.stringify({ reduced, start, fill: rect(indicator), animations: indicator.getAnimations().length })}`);
  verify(getComputedStyle(indicator).pointerEvents === 'none' && getComputedStyle(indicator).backgroundColor !== 'rgba(0, 0, 0, 0)', 'Selection must be visible but never intercept clicks');
  run.click();
  await frame();
  verify(run.ariaPressed === 'true' && find('.run-services-panel') && !find('.changes-panel'), 'Run must be usable immediately, without a second live panel');
  verify(aligned(start, rect(git)) && aligned(end, rect(run)), 'Selection must not move either button');
  const moves = indicator.getAnimations();
  if (reduced) {
    verify(!moves.length && aligned(rect(indicator), end) && !find('.run-panel-summary').getAnimations().length
      && !find('.run-panel-empty').getAnimations().length, 'Reduce Motion must switch the highlight and content immediately');
    git.click();
    await frame();
  } else {
    verify(moves.length === 1 && find('.run-panel-summary').getAnimations().length, 'The highlight and incoming heading should move together');
    const [slide] = moves;
    slide.pause();
    const duration = slide.effect.getTiming().duration;
    const sample = (progress) => {
      slide.currentTime = duration * progress;
      return rect(indicator);
    };
    const stretched = sample(0.26);
    const compressed = sample(0.59);
    const rebound = sample(0.81);
    verify(stretched.width > Math.max(start.width, end.width) && compressed.width < end.width && rebound.width > end.width,
      'Selection must stretch, compress and rebound rather than just translate');
    verify([stretched, compressed, rebound].every(r => r.left >= start.left - 0.5 && r.right <= end.right + 0.5),
      'Elastic movement must stay inside the track');
    const midway = sample(0.25);
    verify(midway.x > start.x + 1 && midway.x < end.x - 1, 'Selection must travel between the labels');
    git.click();
    await frame();
    const [reverse] = indicator.getAnimations();
    verify(slide.playState === 'idle' && reverse, 'Reversing should interrupt the previous slide');
    reverse.pause();
    reverse.currentTime = 0;
    verify(aligned(midway, rect(indicator)), 'Reversal must start at the current position and width');
    reverse.finish();
  }
  verify(git.ariaPressed === 'true' && aligned(rect(indicator), start) && find('.changes-panel')
    && find('.prompt-textarea') === prompt && prompt.value === draft, 'Reversal must restore Git without replacing the draft');
}

export async function verifySelectionMotion({ navigate, send, evaluate }) {
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 700, deviceScaleFactor: 1, mobile: false });
  for (const reduced of [true, false]) {
    await send('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' },
    ] });
    await navigate('scenario=typing');
    await evaluate(`(${checkViewSwitch.toString()})(${reduced})`);
  }
}
