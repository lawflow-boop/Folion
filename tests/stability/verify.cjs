const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
assert.equal(config.identifier, 'app.folion.desktop.beta');
assert.equal(config.productName, 'Folion Beta');
assert.equal(config.version, require('../../package.json').version);
const assets = 'dist/assets';
for (const file of fs.readdirSync(assets).filter(f => f.endsWith('.js'))) {
  const code = fs.readFileSync(path.join(assets, file), 'utf8');
  assert.doesNotMatch(code, /自动成果|表格审查|CaseDeliverablesPane|TabularReviewPane|(?:save|load)_case_(?:tabular|deliverables)|clearfolio_(?:deliverables|tabular)_/);
}
console.log('Beta bundle verified');
