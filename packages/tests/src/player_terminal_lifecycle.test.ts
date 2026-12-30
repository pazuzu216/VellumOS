import fs from 'fs';
import path from 'path';
const { JSDOM } = require('jsdom');

const legacy = (name: string) => fs.readFileSync(path.join(__dirname, '../../server/legacy', name), 'utf8');
const entry = (n: number) => '0#24/12/2026 12:30:10,' + String(n).padStart(3, '0') + ' -  roll' + n + ' = 5 #6:5|1d6:5 # Alice';

function terminal() {
  const { window: w } = new JSDOM(legacy('index_rp.html'), {
    url: 'https://vellum.test/index_rp.html', runScripts: 'outside-only'
  });
  const pending = new Map<number, string>();
  let sequence = 0;
  w.setTimeout = (callback: any) => {
    pending.set(++sequence, typeof callback === 'string' ? callback.replace('()', '') : callback.name);
    return sequence;
  };
  w.clearTimeout = (id: number) => pending.delete(id);
  const requests: string[] = [];
  w.XMLHttpRequest = class {
    open(_method: string, url: string) { requests.push(url); }
    send() {}
  };
  const images: string[] = [];
  w.Image = class { set src(url: string) { images.push(url); } };
  for (const name of ['project-tooltip.js', 'token.js', 'B5.js', 'suggest.js', 'parse.js', 'RPmain.js']) w.eval(legacy(name));
  w.document.forms[0].terning = w.document.getElementById('terning');
  w.document.getElementById('navn').value = 'Alice';
  return { w, requests, images, timers: (name: string) => [...pending.values()].filter(n => n === name) };
}

describe('player terminal lifecycle', () => {
  it('replays unique history once, in order, including rolls with identical timestamps', () => {
    const { w, requests } = terminal();
    try {
      const other = entry(2).replace('roll2', 'other');
      w.AddLog2('data', [entry(2), entry(1), other, entry(1)].join('\r\n'));
      const add = jest.spyOn(w.idice, 'addraw');
      const render = jest.spyOn(w, 'printfineRP');
      w.dawn();
      expect(w.idice.rawinput.slice(1)).toEqual([entry(1), entry(2), other]);
      expect(add).toHaveBeenCalledTimes(3);
      expect(render).toHaveBeenCalledTimes(1);
      expect(requests.filter(url => url.includes('kom=R&'))).toHaveLength(1);
      const history = w.document.getElementById('ext').textContent;
      expect(history).toContain('roll1');
      w.FastReset();
      expect(w.document.getElementById('ext').textContent).toEqual(history);
      expect(w.PrintFineCache).toHaveLength(3);
      expect(w.idice.rawinput).toHaveLength(4);
      expect(add).toHaveBeenCalledTimes(6);
    } finally { w.close(); }
  });

  it('does not rewrite unchanged history or rescan every prior timestamp on insert', () => {
    const { w } = terminal();
    try {
      for (let n = 1; n <= 100; n++) w.AddLog2('data', entry(n));
      const writes = jest.spyOn(w.Storage.prototype, 'setItem');
      const dates = jest.spyOn(w.idice, 'lestid');
      w.dawn();
      expect(w.idice.lengthraw()).toBe(101);
      expect(dates.mock.calls.length).toBeLessThan(400);
      expect(writes.mock.calls.filter(([key]) => String(key).startsWith('mdvc_ts_log2_'))).toHaveLength(0);
      w.idice.addraw(entry(100));
      expect(w.idice.lengthraw()).toBe(101);
    } finally { w.close(); }
  });

  it('ignores superseded MDVC replays and preserves the latest log on restart', async () => {
    const { w } = terminal();
    try {
      w.mdvcversion = 'test';
      w.AddLog2('data', entry(1));
      const render = jest.spyOn(w, 'printfineRP');
      const first = w.RerefreshLog2('data');
      w.localStorage.setItem('mdvc_ts_log2_data_entry1', entry(2));
      await Promise.all([first, w.RerefreshLog2('data')]);
      expect(render).toHaveBeenCalledTimes(1);
      expect(w.idice.rawinput.slice(1)).toEqual([entry(2)]);
    } finally { w.close(); }
  });

  it('keeps one timer per recurring task through input, manual refresh and restart', () => {
    const { w, timers } = terminal();
    try {
      w.dawn();
      for (let n = 0; n < 100; n++) w.isEnter({ which: 65 });
      w.CheckAjax();
      w.dawn();
      w.FastReset();
      expect(timers('SuperWatchdog')).toHaveLength(1);
      expect(timers('watchdog')).toHaveLength(1);
      expect(timers('CheckAjax')).toHaveLength(1);
      expect(timers('refreshHTML')).toHaveLength(1);
    } finally { w.close(); }
  });

  it('only loads the selected logo and initializes tokens once per system change', () => {
    const { w, images } = terminal();
    try {
      const fill = jest.spyOn(w, 'FillTokenList');
      w.dawn();
      expect(images).toHaveLength(0);
      expect(w.document.images.bling.src).toMatch(/diceani2\.gif$/);
      expect(fill).toHaveBeenCalledTimes(1);
      w.SetIndex('system', 8);
      w.syschange();
      expect(w.document.images.bling.src).toMatch(/loop\.gif$/);
      expect(fill).toHaveBeenCalledTimes(2);
    } finally { w.close(); }
  });
});
