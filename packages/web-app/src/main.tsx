import { createRoot } from 'react-dom/client';
import '@vault/viz-ui/tokens.css';
import '@vault/viz-ui/styles.css';
import '@vault/chat-ui/styles.css';
import '@vault/client-core/boards.css';
import '@vault/client-core/merge.css';
import '@vault/client-core/form.css';
import '@vault/client-core/chat.css';
import './styles/obsidian-names.css';
import './styles/app.css';
import { App } from './app.js';
import { applyTheme, readTheme } from './lib/theme.js';

applyTheme(readTheme());
createRoot(document.getElementById('root')!).render(<App />);
