import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './cockpit.css';

const container = document.getElementById('root');
if (!container) throw new Error('#root mount point missing');
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
