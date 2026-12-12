import '../ui/tokens.css';
import '../ui/styles/base.css';
import '../ui/styles/screens.css';
import '../ui/styles/fill.css';
import '../ui/styles/window.css';
import '../ui/styles/editor.css';
import { mountApp } from '../ui/mount';

const params = new URLSearchParams(window.location.search);
const layout = params.get('view') === 'window' ? 'window' : 'popup';
void mountApp(layout, params.get('id'));
