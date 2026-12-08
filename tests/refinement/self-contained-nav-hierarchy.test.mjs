import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../../', import.meta.url);

// These pages used to carry their own inline header; they now use the site's standard <nav>
// (shared.css + responsive-navigation.css/js). The hierarchy rules below still apply to it.
const pages = [
  'how-old-is-my-appliance.html',
  'how-old-is-my-hvac.html',
  'how-old-is-my-plumbing.html',
  'how-old-is-my-electronics.html',
  'serial-number-location-guide.html',
];

const specializedTools = [
  ['/large-loss-decoder', 'Large Loss Decoder'],
  ['/assistant', 'AI Assistant'],
  ['/rcv-acv-calculator', 'RCV / ACV Calculator'],
  ['/sales-tax-decalculator', 'Sales Tax De-Calculator'],
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

for (const file of pages) {
  const html = fs.readFileSync(new URL(file, root), 'utf8');

  const navMatch = html.match(/<nav>([\s\S]*?)<\/nav>/);
  assert.ok(navMatch, `${file} should have the standard site <nav>`);
  const nav = navMatch[1];
  const topLevel = nav.split('<li class="nav-dropdown-item">')[0];
  const panelMatch = nav.match(/<div class="nav-dropdown-panel" role="menu">([\s\S]*?)<\/div>\s*<\/li>/);

  test(`${file}: top-level nav is exactly Home, Serial Number Decoder, Smart Lookup, Resources, Contact, Security & Data`, () => {
    const home = nav.indexOf('>Home<');
    const decoder = nav.indexOf('>Serial Number Decoder<');
    const smartLookup = nav.indexOf('>Smart Lookup<');
    const resourcesToggle = nav.indexOf('class="nav-dropdown-toggle"');
    const resourcesEnd = nav.indexOf('</li>', nav.indexOf('class="nav-dropdown-panel"'));
    const contact = nav.indexOf('>Contact<');
    const security = nav.indexOf('>Security &amp; Data<');

    for (const [name, idx] of [
      ['Home', home], ['Serial Number Decoder', decoder], ['Smart Lookup', smartLookup],
      ['Resources toggle', resourcesToggle], ['Contact', contact], ['Security & Data', security],
    ]) {
      assert.notEqual(idx, -1, `${file}: nav missing ${name}`);
    }

    assert.ok(home < decoder && decoder < smartLookup && smartLookup < resourcesToggle, `${file}: nav order (Home/Decoder/Smart Lookup/Resources) is wrong`);
    // Contact and Security must come after the Resources dropdown closes, not be swallowed inside it.
    assert.ok(contact > resourcesEnd, `${file}: Contact must appear after the Resources dropdown`);
    assert.ok(security > contact, `${file}: Security & Data must appear after Contact`);
  });

  test(`${file}: AI Assistant and Large Loss Decoder are not top-level nav peers`, () => {
    assert.doesNotMatch(topLevel, /AI Assistant/, `${file}: top-level nav must not contain AI Assistant`);
    assert.doesNotMatch(topLevel, /Large Loss Decoder/, `${file}: top-level nav must not contain Large Loss Decoder`);
  });

  test(`${file}: all four specialized/support tools are reachable exactly once from the Resources panel`, () => {
    assert.ok(panelMatch, `${file}: nav should have a Resources panel`);
    for (const [href, label] of specializedTools) {
      const re = new RegExp(`href="${escapeRe(href)}" role="menuitem">${escapeRe(label)}</a>`, 'g');
      assert.equal((panelMatch[1].match(re) || []).length, 1, `${file}: Resources panel should contain ${label} exactly once`);
      const anyHref = new RegExp(`href="${escapeRe(href)}"`, 'g');
      assert.equal((nav.match(anyHref) || []).length, 1, `${file}: ${href} should appear exactly once in the nav`);
    }
  });

  test(`${file}: Resources control has working toggle markup (button + aria + panel)`, () => {
    assert.match(nav, /<button class="nav-dropdown-toggle" type="button" aria-expanded="false" aria-haspopup="true">/);
    assert.match(nav, /<div class="nav-dropdown-panel" role="menu">/);
    assert.match(nav, /<button class="hamburger" id="hamburgerBtn" aria-label="Open menu">/);
  });

  test(`${file}: loads the shared nav stylesheet and script (mobile panel layout, toggle and Escape handling)`, () => {
    assert.match(html, /<link rel="stylesheet" href="shared\.css">/);
    assert.match(html, /<link rel="stylesheet" href="responsive-navigation\.css">/);
    assert.match(html, /<script src="responsive-navigation\.js"><\/script>/);
  });

  test(`${file}: Material Symbols cold-load overflow fix is present`, () => {
    const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
    assert.ok(styleMatch, `${file} should have an embedded <style> block`);
    assert.match(
      styleMatch[1],
      /\.material-symbols-outlined \{[^}]*overflow: hidden;[^}]*white-space: nowrap;[^}]*flex-shrink: 0;/,
      `${file}: .material-symbols-outlined should retain the cold-load overflow containment rule`
    );
  });
}

const sharedNavJs = fs.readFileSync(new URL('responsive-navigation.js', root), 'utf8');
const sharedNavCss = fs.readFileSync(new URL('responsive-navigation.css', root), 'utf8');

test('responsive-navigation.js closes the Resources panel on Escape', () => {
  assert.match(sharedNavJs, /if \(event\.key === 'Escape'\) closeResources\(\);/);
});

test('responsive-navigation.css keeps the mobile Resources panel in flow (avoids horizontal overflow in the drawer)', () => {
  assert.match(sharedNavCss, /\.nav-dropdown-panel \{[^}]*position: static;/);
});
