import fs from 'fs';
import path from 'path';
import vm from 'vm';

const source = fs.readFileSync(path.resolve(__dirname, '../../server/legacy/sheet/4/coc/225/js/modules/brotli-tar.js'), 'utf8');

function fixture() {
  const workers: any[] = [];
  class Worker {
    onmessage!: (event: any) => void;
    onerror!: () => void;
    postMessage = jest.fn();
    terminate = jest.fn();
    constructor(public url: string) { workers.push(this); }
  }
  const window: any = { brotliCompress: jest.fn(), VELLUM_BUILD: { assets: { 'js/workers/brotli-worker.js': '123456789012abcdef' } } };
  vm.runInNewContext(source, { window, Worker, URL, Uint8Array, setTimeout, clearTimeout,
    document: { currentScript: { src: 'https://example.test/sheet/4/coc/225/js/modules/brotli-tar.js?v=abc' } } });
  const reply = (index = 0, result: any = new Uint8Array([42])) => {
    const worker = workers[index];
    const [{ id }] = worker.postMessage.mock.calls[worker.postMessage.mock.calls.length - 1];
    worker.onmessage({ data: { id, result } });
  };
  return { api: window.brotliTar, window, workers, reply };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

test('serializes compression through one same-origin worker without consuming caller buffers', async () => {
  const f = fixture();
  const input = new Uint8Array([1, 2, 3, 4]);
  const a = f.api.compress(input.subarray(1, 3));
  const b = f.api.compress(input);
  expect(f.workers).toHaveLength(1);
  expect(f.workers[0].url).toBe('https://example.test/sheet/4/coc/225/js/workers/brotli-worker.js?v=123456789012');
  expect(f.workers[0].postMessage).toHaveBeenCalledTimes(1);
  const [message, transfer] = f.workers[0].postMessage.mock.calls[0];
  expect(Array.from(message.data)).toEqual([2, 3]);
  expect(message.data.buffer).not.toBe(input.buffer);
  expect(transfer).toEqual([message.data.buffer]);
  f.reply();
  await expect(a).resolves.toEqual(new Uint8Array([42]));
  expect(f.workers[0].postMessage).toHaveBeenCalledTimes(2);
  f.reply();
  await expect(b).resolves.toEqual(new Uint8Array([42]));
  expect(f.window.brotliCompress).not.toHaveBeenCalled();
  jest.advanceTimersByTime(15000);
  expect(f.workers[0].terminate).toHaveBeenCalledTimes(1);
});

test('worker failure rejects active and queued writes and allows a fresh worker', async () => {
  const f = fixture();
  const results = Promise.allSettled([f.api.compress([1]), f.api.compress([2])]);
  f.workers[0].onerror();
  expect((await results).every(result => result.status === 'rejected')).toBe(true);
  expect(f.workers[0].terminate).toHaveBeenCalledTimes(1);
  const next = f.api.compress([3]);
  f.reply(1);
  await expect(next).resolves.toEqual(new Uint8Array([42]));
  expect(f.window.brotliCompress).not.toHaveBeenCalled();
});

test('deadline terminates actual work and rejects every pending operation', async () => {
  const f = fixture();
  const results = Promise.allSettled([f.api.compress([1]), f.api.compress([2])]);
  jest.advanceTimersByTime(120000);
  for (const result of await results) {
    expect(result.status).toBe('rejected');
    if (result.status === 'rejected') expect(result.reason.message).toMatch(/timed out/);
  }
  expect(f.workers[0].terminate).toHaveBeenCalledTimes(1);
});

test('queue overflow is explicit and does not cancel already accepted work', async () => {
  const f = fixture();
  const jobs = Array.from({ length: 16 }, () => f.api.compress([1]));
  await expect(f.api.compress([2])).rejects.toThrow('queue limit');
  for (let i = 0; i < 16; i++) f.reply();
  await expect(Promise.all(jobs)).resolves.toHaveLength(16);
  const active = f.api.compress([1]);
  const large = new Uint8Array(64 * 1024 * 1024 + 1);
  await expect(f.api.compress(large)).rejects.toThrow('queue limit');
  f.reply();
  await active;
  const exportJob = f.api.compress(large);
  f.reply();
  await expect(exportJob).resolves.toEqual(new Uint8Array([42]));
});

test('malformed replies fail explicitly without blocking subsequent jobs', async () => {
  const f = fixture();
  const result = f.api.compress([1]);
  const assertion = expect(result).rejects.toThrow('invalid data');
  f.reply(0, 'not bytes');
  await assertion;
  const next = f.api.compress([2]);
  f.reply();
  await expect(next).resolves.toEqual(new Uint8Array([42]));
});
