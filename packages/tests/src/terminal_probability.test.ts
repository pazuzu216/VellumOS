import fs from 'fs';
import path from 'path';
import vm from 'vm';

const legacy = (name: string) => fs.readFileSync(path.join(__dirname, '../../server/legacy', name), 'utf8');

describe.each(['RP', 'SL'])('%s terminal probability display', name => {
  const source = legacy(name + 'main.js');
  const shared = legacy('B5.js');
  const page = legacy('index_' + name.toLowerCase() + '.html');
  const ctx = vm.createContext({ Les: () => 0 });
  new vm.Script(source);
  vm.runInContext(shared, ctx);
  vm.runInContext(source.slice(source.indexOf('function IsDice('), source.indexOf('function Stat_Raw_All(')), ctx);
  vm.runInContext('Math.random = () => { throw Error("Unexpected sampling"); }', ctx);

  test('loads shared statistics before the terminal without the old generator', () => {
    expect(page).toContain('src="B5.js"');
    expect(page.indexOf('src="B5.js"')).toBeLessThan(page.indexOf('src="' + name + 'main.js"'));
    expect(source + shared).not.toMatch(/\b(?:KISS07|Mash)\b/i);
  });

  test('retains ordinary and lower-is-better statistics', () => {
    expect(ctx.lucky(0, 6, 5)).toBeCloseTo(2 / 6);
    expect(ctx.lucky(1, '2t6', 7)).toBeCloseTo(21 / 36);
    expect(ctx.lucky_b5(1, '2t6', 0)).toBeCloseTo(0.5833);
    expect(ctx.lucky_b5(1, '6d10', 33)).toBeCloseTo(0.527626, 12);
    ctx.Les = () => 2;
    try { expect(ctx.lucky(1, '3d6', 4)).toBeCloseTo(100 * 4 / 216); }
    finally { ctx.Les = () => 0; }
  });

  test('matches independently counted outcomes on either side of 50000', () => {
    for (const sides of [223, 224]) {
      for (const target of [2, 175, 303, 2 * sides, 2 * sides + 1]) {
        let hits = 0;
        for (let a = 1; a <= sides; a++) {
          for (let b = 1; b <= sides; b++) if (a + b >= target) hits++;
        }
        expect(ctx.lucky(1, '2d' + sides, target)).toBeCloseTo(hits / (sides * sides), 12);
      }
    }
  });

  test('large rolls use inclusive tails and bounded work', () => {
    expect(ctx.lucky(1, '6d10', 33)).toBeCloseTo(527626 / 1000000, 12);
    expect(ctx.lucky(1, '6T10', 33.5)).toBeCloseTo(472374 / 1000000, 12);
    expect(ctx.lucky(1, '20d6', 120)).toBeCloseTo(1 / 6 ** 20, 20);
    expect(ctx.lucky(1, '10000d6', 35000)).toBe(-0.5);
    expect(ctx.lucky(1, '2d1', 2)).toBe(1);
  });
});
