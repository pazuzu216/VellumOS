'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { marked } = require('marked');
const { chromium } = require('playwright');
const { sha256 } = require('./vellumos-release-lib.cjs');

const root = path.resolve(__dirname, '..');
const guide = path.join(root, 'docs/guide');
const output = path.resolve(process.argv[2] || 'release-artifacts');
const read = name => fs.readFileSync(path.join(guide, name), 'utf8');
const index = read('README.md');
const chapters = [...index.matchAll(/^\d+\. \[(.+?)\]\(([\w-]+\.md)\)$/gm)];
const version = index.match(/^Windows Preview ([\w.-]+)/m)[1];
const repo = 'https://github.com/pazuzu216/VellumOS/blob/main/';
const id = file => file.split('.')[0];

function chapter([, title, file], i) {
  const source = read(file).split('\n---\n')[0];
  if (!source.startsWith('# ' + title + '\n')) throw Error('Chapter title mismatch: ' + file);
  return '<section id="' + id(file) + '"><header>VellumOS &amp; TSim / Getting Started <a href="#contents">Contents</a></header>' +
    '<div class="number">Chapter ' + (i+1) + '</div>' + marked.parse(source) + '</section>';
}

async function build() {
  if (!chapters.length || chapters.length !== fs.readdirSync(guide).filter(f => f.endsWith('.md') && f !== 'README.md').length)
    throw Error('Check chapter list');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    const toc = chapters.map(([, title, file], i) =>
      '<a href="#' + id(file) + '"><b>' + (i+3) + '</b>' + title + '</a>').join('');
    let body = '<section class="cover"><header>VellumOS &amp; TSim</header><h1>Getting Started</h1>' +
      '<p>Desktop, shared files and tabletop play</p><img src="../northwatch-desktop.png" alt="Northwatch desktop">' +
      '<h2>Windows Preview ' + version + '</h2><p>For users, hosts, game masters and players</p></section>' +
      '<section id="contents"><header>VellumOS &amp; TSim / Getting Started</header><h1>Contents</h1>' +
      '<p>Start with a tour, set up a server or go straight to joining a game.</p><nav>' + toc + '</nav></section>' +
      chapters.map(chapter).join('');
    body = body.replace(/src="([^"]+)"/g, (_, file) => {
      const image = path.resolve(guide, file);
      if (!image.startsWith(path.join(root,'docs') + path.sep) || !image.endsWith('.png')) throw Error(file);
      return 'src="data:image/png;base64,' + fs.readFileSync(image).toString('base64') + '"';
    }).replace(/href="([^"]+)"/g, (match, url) => {
      if (/^(https?:|#)/.test(url)) return match;
      if (chapters.some(c => c[2] === url)) return 'href="#' + id(url) + '"';
      return 'href="' + repo + path.posix.normalize('docs/guide/' + url) + '"';
    });

    await page.setContent('<!doctype html><html lang="en"><title>VellumOS and TSim | Getting Started</title><style>' +
      fs.readFileSync(path.join(guide,'print.css'),'utf8') + '</style><body>' + body + '</body></html>');
    await page.emulateMedia({media:'print'});
    await page.evaluate(async () => {
      await Promise.all([...document.images].map(img => img.decode()));
      for (const link of document.links) if (link.hash && !link.host && !document.querySelector(link.hash)) throw Error(link.hash);
      for (const s of document.querySelectorAll('section')) {
        const end = s.lastElementChild.getBoundingClientRect().bottom;
        if (end > s.getBoundingClientRect().bottom - 65 || s.scrollWidth > s.clientWidth) throw Error('Overflow: ' + s.id);
      }
    });
    fs.mkdirSync(output, {recursive:true});
    const name = 'VellumOS-Getting-Started.pdf';
    const pdf = await page.pdf({format:'A4', printBackground:true, tagged:true, outline:true});
    fs.writeFileSync(path.join(output,name),pdf);
    fs.writeFileSync(path.join(output,name+'.sha256'),sha256(pdf)+'  '+name+'\n');
  } finally { await browser.close(); }
}
build().catch(error => {console.error(error);process.exitCode=1;});
