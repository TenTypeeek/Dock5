import { createRoot } from 'react-dom/client';
import { web } from './api.js';
import App from './App.jsx';
import TitleBar from './TitleBar.jsx';
import './styles.css';

// The browser has its own window frame; the desktop app draws one to match.
if (!web) document.documentElement.classList.add('desktop');

createRoot(document.getElementById('root')).render(web ? <App /> : <><TitleBar /><div className="window"><App /></div></>);
