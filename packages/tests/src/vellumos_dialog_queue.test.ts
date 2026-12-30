import fs from 'fs';
import path from 'path';
import vm from 'vm';
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../../server/legacy/sheet/4/coc/225/js/ui/custom-dialogs.js'), 'utf8');

it('keeps concurrent permission and install confirmations alive until each receives its own answer', async () => {
  const dom = new JSDOM('<body></body>');
  try {
    const context: any = { window: dom.window, document: dom.window.document, setTimeout, clearTimeout, console };
    vm.createContext(context); vm.runInContext(source.slice(0, source.indexOf('function showSaveOptionsDialog(')), context);
    const first = context.showCustomConfirm('Storage access', { title: 'App Permission', confirmText: 'Allow', cancelText: 'Deny' });
    const second = context.showCustomConfirm('Install required apps', { title: 'Install Required Apps', confirmText: 'Install', cancelText: 'Skip' });
    for (let i = 0; i < 4; i++) await Promise.resolve();
    const active = () => dom.window.document.querySelector('.custom-dialog-overlay:not([style*="fadeOut"])');
    expect(active().textContent).toContain('Storage access');
    const originalAllow = active().querySelector('.custom-dialog-btn-primary');
    originalAllow.click();
    await expect(first).resolves.toBe(true);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(active().textContent).toContain('Install required apps');
    expect(originalAllow.disabled).toBe(true);
    originalAllow.click();
    expect(active().textContent).toContain('Install required apps');
    active().querySelector('.custom-dialog-btn-secondary').click();
    await expect(second).resolves.toBe(false);
  } finally { dom.window.close(); }
});

it('preserves the results of a queued alert and text prompt', async () => {
  const dom = new JSDOM('<body></body>');
  try {
    const context: any = { window: dom.window, document: dom.window.document, setTimeout, clearTimeout, console };
    vm.createContext(context); vm.runInContext(source.slice(0, source.indexOf('function showSaveOptionsDialog(')), context);
    const alert = context.showCustomAlert('First notice');
    const prompt = context.showCustomPrompt('Investigator name', { defaultValue: 'Henry Cole' });
    for (let i = 0; i < 4; i++) await Promise.resolve();
    const active = () => dom.window.document.querySelector('.custom-dialog-overlay:not([style*="fadeOut"])');
    expect(active().textContent).toContain('First notice');
    active().querySelector('button').click(); await alert;
    for (let i = 0; i < 4; i++) await Promise.resolve();
    active().querySelector('input').value = 'Alice Marsh';
    active().querySelector('.custom-dialog-btn-primary').click();
    await expect(prompt).resolves.toBe('Alice Marsh');
  } finally { dom.window.close(); }
});
