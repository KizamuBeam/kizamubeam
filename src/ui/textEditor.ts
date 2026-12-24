// Text input on the canvas.
import { $ } from '../dom';
import { Editor } from '../editor';
import { attachTextEditorSpell } from '../spellUi';
import { openSettings } from '../settings/dialog';
import { t } from '../i18n';

// ---------- Texteingabe ----------

export function buildTextEditor(ed: Editor) {
  const box = $('#texteditor');
  const ta = box.querySelector('textarea')!;
  let target: import('../model').Obj | null = null;
  let snapDone = false;
  const applyText = (val: string) => {
    if (!target) return;
    if (!snapDone) {
      ed.snapshot(t('Text bearbeiten'));
      snapDone = true;
    }
    ed.setText(target, val);
  };
  const close = () => {
    if (!target) return;
    const obj = target;
    target = null;
    spell.onClose();
    box.hidden = true;
    ed.removeIfEmptyText(obj);
    ed.canvas.focus();
  };
  const spell = attachTextEditorSpell(box, ta, {
    getTarget: () => target,
    onReplace: applyText,
    openSettings: () => {
      close();
      void openSettings('general', 'general.spellDicts');
    },
  });
  ed.textEditor = (o, isNew) => {
    close();
    target = o;
    snapDone = isNew; // neuer Text: Snapshot wurde schon beim Anlegen erstellt
    ta.value = o.shape.kind === 'text' ? o.shape.text : '';
    const stage = $('#stage').getBoundingClientRect();
    const p = ed.toScreen({ x: o.m[4], y: o.m[5] });
    box.style.left = `${Math.max(4, Math.min(stage.width - 310, p.x))}px`;
    box.style.top = `${Math.max(4, Math.min(stage.height - 150, p.y + 12))}px`;
    box.hidden = false;
    spell.onOpen();
    ta.focus();
    setTimeout(() => ta.focus(), 0);
  };
  ta.addEventListener('input', () => {
    applyText(ta.value);
    spell.onInput();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      close();
    }
    e.stopPropagation();
  });
  ed.canvas.addEventListener('pointerdown', () => {
    if (target && ed.tool !== 'text') close();
  }, true);
  ta.addEventListener('blur', () => setTimeout(() => !box.contains(document.activeElement) && close(), 0));
}
