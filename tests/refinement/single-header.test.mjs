import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

// The "how old is my X" template pages used to render their own inline header
// (nav-inner + nav-logo markers). They now use the site's standard <nav>; these
// checks make sure each renders exactly one header and no leftover legacy shell.
const pages = [
  'how-old-is-my-appliance.html',
  'how-old-is-my-hvac.html',
  'how-old-is-my-plumbing.html',
  'how-old-is-my-electronics.html',
  'serial-number-location-guide.html',
];

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

test('no root page still uses the legacy static header shell', () => {
  const rootHtml = fs.readdirSync(new URL('../../', import.meta.url)).filter((f) => f.endsWith('.html'));
  const legacy = rootHtml.filter((f) => {
    const html = read(f);
    return html.includes('class="nav-inner"') && html.includes('class="nav-logo"');
  });
  assert.deepEqual(legacy, [], 'pages should use the standard <nav>, not the legacy static header shell');
});

for (const file of pages) {
  test(`${file} renders exactly one site header`, () => {
    const html = read(file);
    assert.equal(countOccurrences(html, '<nav>'), 1, `${file} should render exactly one standard <nav>`);
    assert.equal(countOccurrences(html, '<header'), 0, `${file} should not keep a legacy <header> element`);
  });

  test(`${file} does not duplicate mobile menu controls`, () => {
    const html = read(file);
    assert.equal(countOccurrences(html, 'id="hamburgerBtn"'), 1, `${file} should have exactly one #hamburgerBtn button`);
    for (const legacy of ['id="mobile-toggle"', 'id="mobile-menu"', 'class="nav-links"', 'class="mobile-menu"']) {
      assert.equal(countOccurrences(html, legacy), 0, `${file} should not keep legacy nav markup ${legacy}`);
    }
  });

  test(`${file} header link set is not duplicated`, () => {
    const nav = read(file).match(/<nav>[\s\S]*?<\/nav>/);
    assert.ok(nav, `${file} should contain the standard <nav>`);
    const links = nav[0].replace(/<a href="\/" class="logo"[\s\S]*?<\/a>/, '');
    for (const href of ['/decoder-tool', '/smart-lookup', '/item-history-guides', '/assistant', '/methodology', '/contact', '/security']) {
      assert.equal(countOccurrences(links, `href="${href}"`), 1, `${file} nav should link to ${href} exactly once`);
    }
  });
}
