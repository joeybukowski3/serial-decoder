// Writes the plain HTML copy of lib/parts-finder/tree.js into appliance-parts-finder.html,
// between the two "parts reference" comments. Run it after changing the tree.
import { readFile, writeFile } from 'node:fs/promises';
import { renderReferenceHtml } from '../lib/parts-finder/helpers.js';

const page = new URL('../appliance-parts-finder.html', import.meta.url);
const html = await readFile(page, 'utf8');
const marked = /(<!-- parts reference: start[^>]*-->\n)[\s\S]*?(\s*<!-- parts reference: end -->)/;
if (!marked.test(html)) throw new Error('Could not find the parts reference comments.');
await writeFile(page, html.replace(marked, (_, start, end) => start + renderReferenceHtml() + end), 'utf8');
console.log('Updated the parts reference in appliance-parts-finder.html.');
