import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Guard } from './Guard';
import { startMotion } from './motion';
import '@fontsource-variable/golos-text';
import '@fontsource-variable/unbounded';
import './styles.css';

startMotion();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Guard where="панель целиком" whole>
      <App />
    </Guard>
  </StrictMode>,
);
