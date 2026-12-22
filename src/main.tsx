import { createRoot } from 'react-dom/client';
import '@fontsource/great-vibes/latin-400.css';
import '@fontsource/cormorant-garamond/latin-400.css';
import '@fontsource/cormorant-garamond/latin-500.css';
import '@fontsource/cormorant-garamond/latin-600.css';
import '@fontsource/cormorant-garamond/latin-400-italic.css';
import '@fontsource/cormorant-garamond/vietnamese-400.css';
import '@fontsource/cormorant-garamond/vietnamese-500.css';
import '@fontsource/cormorant-garamond/vietnamese-400-italic.css';
import '@fontsource/great-vibes/vietnamese-400.css';
import './styles.css';
import './surprise.css';
import App from './App';

// StrictMode is intentionally omitted: it double-mounts effects in dev, which
// would create two WebGL contexts and two camera sessions.
createRoot(document.getElementById('root')!).render(<App />);
