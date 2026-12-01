import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

const url = new URL(window.location.href);
// Clean up old bookmarked login links without retaining their secret.
if (url.searchParams.has('token')) {
  url.searchParams.delete('token');
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
