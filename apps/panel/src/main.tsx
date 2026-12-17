import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startMotion } from './motion';
import '@fontsource-variable/golos-text';
import '@fontsource-variable/unbounded';
import './styles.css';

startMotion();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
