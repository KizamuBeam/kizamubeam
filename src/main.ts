import './storageMigration';
import './style.css';
import { startupSync } from './sync';
import { loadBigAutosave } from './autosaveStore';

// Einstellungen aus dem Sync-Ordner übernehmen, bevor die App sie liest (ohne Sync-Ordner sofort weiter)
// Große automatische Sicherung vorher lesen: der Editor stellt seinen Stand ohne zu warten wieder her
void startupSync()
  .catch(() => {})
  .then(() => loadBigAutosave())
  .then(() => import('./app'));
