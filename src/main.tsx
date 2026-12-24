import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { isScreenshotWindowHash } from './core/screenshot/window';
import { isComputerPreviewWindowHash } from './core/computer/preview';

async function mount() {
  const root = ReactDOM.createRoot(document.getElementById('root')!);
  if (isComputerPreviewWindowHash(window.location.hash)) {
    document.documentElement.classList.add('computer-preview-document');
    // This window has a deliberately restricted preload. Do not import the
    // app stores, browser bridge, provider startup, or main-window effects.
    const { default: ComputerPreviewWindow } = await import('./components/computer/ComputerPreviewWindow');
    root.render(<React.StrictMode><ComputerPreviewWindow /></React.StrictMode>);
    return;
  }
  // Browser-only previews need their shim before importing the app's stores.
  await import('./core/browser/bridge');
  const { default: Component } = isScreenshotWindowHash(window.location.hash)
    ? await import('./components/screenshot/ScreenshotWindowRoot')
    : await import('./App');
  if (!isScreenshotWindowHash(window.location.hash)) {
    // Resolve startup-only changes before the composer acquires focus.
    const { startup, classicMode } = await import('./stores/blocks.store');
    window.addEventListener('keydown', event => {
      if (event.isTrusted && (event.metaKey || event.ctrlKey) && event.shiftKey && event.code === 'F10') {
        event.preventDefault();
        classicMode(true);
        // A render failure may have already unmounted the shell.
        if (!document.getElementById('root')?.firstElementChild) window.location.reload();
      }
    }, true);
    await startup(() => !document.querySelector('dialog[open],[aria-modal=true],:active') && document.activeElement === document.body);
  }
  root.render(<React.StrictMode><Component /></React.StrictMode>);
}

void mount();
