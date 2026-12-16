import * as React from 'react';
import { createRoot } from 'react-dom/client';
import AdminApp from './App';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AdminApp />
  </React.StrictMode>,
);
