import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {installApiFetchRewrite} from './utils/apiConfig';

installApiFetchRewrite();

createRoot(document.getElementById('root')!).render(<App />);
