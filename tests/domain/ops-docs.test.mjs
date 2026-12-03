import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {fixture,moduleAt,root} from '../helpers.mjs';

const opsDocs=['docs/ops/install.md','docs/ops/operation.md','docs/ops/backup-restore.md','docs/ops/update-rollback.md','docs/ops/network.md','docs/ops/load-and-drills.md'];
const files=[...opsDocs,'deploy/systemd/friends-defense.service','deploy/systemd/friends-defense.env.example','deploy/examples/local.env.example'];
const envExamples=['deploy/systemd/friends-defense.env.example','deploy/examples/local.env.example'];
const variables=['ADMIN_TOKEN','COOKIE_SECURE','DATA_DIR','DISCORD_TOKEN','HOST','PORT','PUBLIC_ORIGIN'];
const read=relative=>readFileSync(join(root,relative),'utf8');

test('ops documents and examples exist and are written in Russian', () => {
  for(const relative of files)assert.ok(existsSync(join(root,relative)),relative);
  for(const relative of opsDocs){
    const letters=[...read(relative).matchAll(/\p{L}/gu)].map(match=>match[0]);
    const cyrillic=letters.filter(letter=>/\p{Script=Cyrillic}/u.test(letter)).length;
    assert.ok(cyrillic/letters.length>0.6,relative);
  }
});

test('ops documents cover the operator commands and forbid touching the real env file', () => {
  const combined=opsDocs.map(read).join('\n');
  for(const phrase of ['dist/ops.js backup','dist/ops.js verify','dist/ops.js restore','dist/ops.js check','dist/ops.js verify-release','--service-env','--config-env=','replaced-','cp -n','backup-status','/usr/bin/node','apk add nodejs','0640','nft -c','dist/tools/load.mjs','dist/tools/drills.mjs','npm cache verify','sudoedit'])
    assert.ok(combined.includes(phrase),phrase);
  for(const relative of opsDocs){
    const text=read(relative);
    assert.doesNotMatch(text,/>\s*\.env\b/,relative);
    assert.doesNotMatch(text,/cp\s+(?!-n)[^\n]*\s\.env\s*$/m,relative);
  }
});

test('environment examples are secret-free and accepted by the runtime loader', async () => {
  const {parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');
  for(const relative of envExamples){
    const env=parseEnv(read(relative));
    assert.deepEqual(Object.keys(env).sort(),variables,relative);
    assert.equal(env.DISCORD_TOKEN,'',relative);
    assert.equal(env.ADMIN_TOKEN,'',relative);
    const copy=join(fixture(),'example.env');
    writeFileSync(copy,read(relative).replace(/^ADMIN_TOKEN=.*$/m,'ADMIN_TOKEN='+'x'.repeat(40)));
    const config=parseRuntimeConfig(['--config-env='+copy]);
    assert.equal(config.discordToken,'',relative);
    assert.equal(config.source,'file',relative);
  }
});

test('systemd unit runs service mode as a non-root user with an EnvironmentFile', () => {
  const unit=read('deploy/systemd/friends-defense.service');
  assert.match(unit,/--service-env/);
  assert.match(unit,/EnvironmentFile=/);
  assert.match(unit,/^User=friends-defense$/m);
  assert.doesNotMatch(unit,/User=root/);
  assert.doesNotMatch(unit,/--config-env/);
});
