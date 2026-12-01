#!/usr/bin/env node
// Regenerate skills/<mode>-mode/SKILL.md from lib/studio-mode-instructions.ts, the
// single source of truth. Run after editing the mode instructions so the checked-in
// skill files stay in sync: npm run gen:skills
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { studioModeSkillDocument } = await import(resolve(root, 'lib/studio-mode-instructions.ts'));

for (const mode of ['html', 'video']) {
  const out = resolve(root, 'skills', `${mode}-mode`, 'SKILL.md');
  writeFileSync(out, studioModeSkillDocument(mode), 'utf8');
  console.log(`✓ ${out.replace(`${root}/`, '')}`);
}
