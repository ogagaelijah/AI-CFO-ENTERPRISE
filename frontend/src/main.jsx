import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';

import { initSentry } from './services/sentry';
import './index.css';
import App from './App.jsx';

// Initialize the local database immediately on app boot
import './db/localDB.js'; 

// Init Sentry before anything renders
initSentry();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HelmetProvider>
      <App />
    </HelmetProvider>
  </StrictMode>
);