import { IncomingMessage, ServerResponse } from 'http';
import request from 'supertest';
const { JSDOM } = require('jsdom');

describe('development toolchain compatibility', () => {
  it('transpiles typed code and preserves mock assertions', () => {
    const value: number = 7;
    const callback = jest.fn((input: number): number => input + 1);
    expect(callback(value)).toBe(8);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(7);
  });

  it('retains the Jasmine runner', () => {
    expect((global as any).jasmine).toBeDefined();
  });

  it('retains legacy fake timers without replacing Date.now', () => {
    const now = Date.now;
    jest.useFakeTimers();
    try {
      const callback = jest.fn();
      setTimeout(callback, 25);
      expect(Date.now).toBe(now);
      jest.advanceTimersByTime(24);
      expect(callback).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps DOM fixtures available without remote resources', () => {
    const dom = new JSDOM('<p id="value">Original value</p>', { runScripts: 'outside-only' });
    try {
      expect(dom.window.document.querySelector('#value')?.textContent).toBe('Original value');
      dom.window.eval('document.querySelector("#value").textContent = "Updated value";');
      expect(dom.window.document.querySelector('#value')?.textContent).toBe('Updated value');
    } finally {
      dom.window.close();
    }
  });

  it('preserves the Supertest JSON request/response flow', async () => {
    const app = (req: IncomingMessage, res: ServerResponse) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ received: JSON.parse(body) }));
      });
    };
    const response = await request(app).post('/probe').send({ marker: 'neutral-fixture' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: { marker: 'neutral-fixture' } });
  });

  it('detects a deliberately wrong assertion in the isolated negative control', () => {
    expect(1).toBe(process.env.VELLUMOS_TOOLCHAIN_NEGATIVE === '1' ? 2 : 1);
  });
});
