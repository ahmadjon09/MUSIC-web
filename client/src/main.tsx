import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { bootBrowserRuntime, RootApp } from './boot';

bootBrowserRuntime();

createRoot(document.getElementById('root')!).render(<RootApp />);
