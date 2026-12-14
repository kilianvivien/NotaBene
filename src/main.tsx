import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { ErrorBoundary } from './app/ErrorBoundary';
import '@fontsource/lora/latin-400.css';
import '@fontsource/lora/latin-400-italic.css';
import '@fontsource/lora/latin-500.css';
import '@fontsource/lora/latin-600.css';
import '@fontsource/lora/latin-700.css';
import './lib/i18n';
import './styles/globals.css';
import { appWindow } from './lib/adapters';

performance.mark('notabene-start');

// Before the first paint, so a see-through surface never flashes opaque (or
// the reverse) while React mounts.
document.documentElement.dataset.windowMaterial = String(appWindow.windowMaterial);

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
