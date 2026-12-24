import './storageMigration';
import './style.css';
import { startupSync } from './sync';
import { loadBigAutosave } from './autosaveStore';
import { loadLanguage } from './i18n';

// Einstellungen aus dem Sync-Ordner übernehmen, bevor die App sie liest (ohne Sync-Ordner sofort weiter)
// Große automatische Sicherung vorher lesen: der Editor stellt seinen Stand ohne zu warten wieder her
// The active language's file too: modules of the app translate texts while they load
void startupSync()
  .catch(() => {})
  .then(() => loadBigAutosave())
  .then(() => loadLanguage())
  .then(() => import('./app'));
