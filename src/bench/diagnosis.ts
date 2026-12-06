// 9bench — GPU diagnosis (stage 1 of PLAN-DIAGNOSE-2026-12-06).
//
// Only signals a browser reports reliably (see /methodology "Diagnoses"):
//   - a software rasteriser in the WebGL renderer string
//     (Chrome/Edge: SwiftShader, Microsoft Basic Render Driver / WARP;
//      Firefox keeps "llvmpipe" and "Basic Render Driver")
//   - WebGPU missing entirely (live check only)
//   - a stored result with no GPU name AND no GPU measurement (since Chrome 139
//     removed the SwiftShader fallback, such runs often end up here — so this
//     variant is worded as a possibility, not a finding)
// We never claim a second GPU exists: Chrome on Windows ignores
// powerPreference, so a dual-GPU laptop cannot be detected from a page.

export type GpuDiagnosisKind = 'software' | 'no-gpu-unknown' | 'no-webgpu';

export interface GpuDiagnosis {
  kind: GpuDiagnosisKind;
  title: string;
  body: string;
  steps: Array<{ label: string; text: string }>;
  footnote: string;
}

const SOFTWARE_RENDERER = /swiftshader|basic render driver|llvmpipe|softpipe|\bwarp\b|software rasteri[sz]er/i;

export function isSoftwareRenderer(name: string | null | undefined): boolean {
  return !!name && SOFTWARE_RENDERER.test(name);
}

const FIX_STEPS: GpuDiagnosis['steps'] = [
  { label: 'Chrome', text: 'Settings → System → turn on “Use graphics acceleration when available”, then Relaunch. chrome://gpu shows the current status.' },
  { label: 'Edge', text: 'Settings → System and performance → turn on “Use graphics acceleration when available”, then restart Edge.' },
  { label: 'Firefox', text: 'Settings → General → Performance → untick “Use recommended performance settings”, tick “Use hardware acceleration when available”, restart.' },
  { label: 'Still the same?', text: 'Update the graphics driver from your GPU or laptop maker. In a virtual machine or over Remote Desktop a real GPU is often not available at all — then this is expected.' },
];

const FOOTNOTE = 'Your CPU and RAM results are unaffected. Run the test again after the change to get a GPU score.';

function software(name: string): GpuDiagnosis {
  return {
    kind: 'software',
    title: 'Graphics acceleration is off — the GPU was not measured',
    body: `The browser reported “${name}”, which is a software stand-in that draws with the CPU, not your graphics card. Usually hardware acceleration is switched off in the browser or the graphics driver is not working. In a virtual machine or a remote session it is normal.`,
    steps: FIX_STEPS,
    footnote: FOOTNOTE,
  };
}

/** Diagnosis for a stored result (result page). Null when nothing to say. */
export function diagnoseStored(gpuName: string | null | undefined, gflops: number): GpuDiagnosis | null {
  if (Number(gflops) > 0) return null;
  const name = (gpuName || '').trim();
  if (isSoftwareRenderer(name)) return software(name);
  if (!name) {
    return {
      kind: 'no-gpu-unknown',
      title: 'The GPU was not measured',
      body: 'This run has no GPU name and no GPU measurement. A common cause is that hardware acceleration is switched off in the browser or the graphics driver is not working; a browser that does not support WebGPU, a privacy mode or a virtual machine can do the same. We cannot tell which from the stored result.',
      steps: FIX_STEPS,
      footnote: FOOTNOTE,
    };
  }
  return null;
}

/** Live check before a test starts (test pages). Null when nothing to say. */
export function diagnoseLive(rendererName: string | null | undefined): GpuDiagnosis | null {
  if (isSoftwareRenderer(rendererName)) return software(String(rendererName));
  if (typeof navigator !== 'undefined' && !('gpu' in navigator)) {
    return {
      kind: 'no-webgpu',
      title: 'WebGPU is not available in this browser',
      body: 'The GPU part will be skipped and you get a CPU + RAM result. Updating the browser often helps; if acceleration is switched off, WebGPU is off too.',
      steps: FIX_STEPS.slice(0, 3),
      footnote: 'Recent Chrome, Edge, Firefox and Safari versions support WebGPU; on Android it depends on the phone.',
    };
  }
  return null;
}

/** Fill a <GpuDiagnosisNotice> element. Text only — no innerHTML. */
export function renderDiagnosis(root: HTMLElement | null, d: GpuDiagnosis | null): void {
  if (!root) return;
  if (!d) { root.hidden = true; return; }
  root.dataset.kind = d.kind;
  const q = (s: string) => root.querySelector<HTMLElement>(s);
  q('[data-diag-title]')!.textContent = d.title;
  q('[data-diag-body]')!.textContent = d.body;
  const list = q('[data-diag-steps]')!;
  list.textContent = '';
  for (const s of d.steps) {
    const li = document.createElement('li');
    const b = document.createElement('strong');
    b.textContent = s.label + ': ';
    li.append(b, document.createTextNode(s.text));
    list.append(li);
  }
  q('[data-diag-foot]')!.textContent = d.footnote;
  root.hidden = false;
}
