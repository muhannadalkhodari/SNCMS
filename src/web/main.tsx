import {deviceVault} from './offline/vault.ts';
import {CertificateDesk} from './CertificateDesk.tsx';
import {SkillsDesk} from './SkillsDesk.tsx';
import {VolunteerDesk} from './VolunteerDesk.tsx';
import {PaperDesk} from './PaperDesk.tsx';
import {OfflineWorkspace} from './offline/OfflineWorkspace.tsx';
import {PublicResults} from './PublicResults.tsx';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import '@fontsource/noto-sans-arabic/400.css';
import '@fontsource/noto-sans-arabic/700.css';
import '@fontsource/baloo-bhaijaan-2/700.css';
import '@fontsource/nunito/900.css';
import './styles.css';
const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');
createRoot(root).render(location.pathname==='/certificates'?<CertificateDesk/>:location.pathname==='/skills'?<SkillsDesk/>:location.pathname==='/volunteers'?<VolunteerDesk/>:location.pathname==='/paper'?<PaperDesk/>:location.pathname==='/offline'?<OfflineWorkspace/>:location.pathname==='/results'?<PublicResults/>:location.pathname==='/arena'?<PublicResults arena/>:<App />);

if(import.meta.env.PROD&&location.protocol==='https:'&&'serviceWorker' in navigator){void navigator.serviceWorker.register('/sw.js').catch(()=>{});}

window.addEventListener('pagehide',()=>deviceVault.lock());
