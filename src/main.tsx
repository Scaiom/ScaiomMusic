import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/theme.css';
import App from './App';

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('ScaiomMusic failed to mount: #root element not found.');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
