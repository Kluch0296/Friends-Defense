import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {scanText} from '../../scripts/release-scan.mjs';
import {fixture,moduleAt,root} from '../helpers.mjs';

const read=relative=>readFileSync(join(root,relative),'utf8');
const unit=read('deploy/systemd/friends-defense.service');
const timer=read('deploy/systemd/friends-defense-backup-check.timer');
const check=read('deploy/systemd/friends-defense-backup-check.service');
const envExample=read('deploy/systemd/friends-defense.env.example');
const nginx=read('deploy/nginx/friends-defense.conf.example');
const nft=read('deploy/nftables/friends-defense.nft.example');
const newFiles=[
  'deploy/systemd/friends-defense-backup-check.service','deploy/systemd/friends-defense-backup-check.timer',
  'deploy/nftables/friends-defense.nft.example','deploy/nginx/friends-defense.conf.example',
];

test('systemd unit runs service mode as a non-root user with limits and kill signal', () => {
  assert.match(unit,/ExecStart=\/usr\/bin\/node /);
  assert.match(unit,/^ExecStart=\/usr\/bin\/node --max-semi-space-size=16 \/opt\/friends-defense\/current\/dist\/main\.js /m);
  assert.match(unit,/--service-env/);
  assert.match(unit,/^ExecStart=.* --discord-register-timeout-ms=60000$/m,'slash registration waits out Discord rate limits on the host');
  assert.match(unit,/EnvironmentFile=\/etc\/friends-defense\/friends-defense\.env/);
  assert.match(unit,/^User=friends-defense$/m);
  assert.match(unit,/^KillSignal=SIGTERM$/m);
  assert.match(unit,/^Restart=on-failure$/m);
  assert.match(unit,/^TasksMax=\d+$/m);
  assert.match(unit,/^LimitNOFILE=\d+$/m);
  const high=Number(/^MemoryHigh=(\d+)M$/m.exec(unit)?.[1]);
  const max=Number(/^MemoryMax=(\d+)M$/m.exec(unit)?.[1]);
  assert.ok(high>0&&max>0,'MemoryHigh and MemoryMax are set in MiB');
  assert.ok(high<max,'MemoryHigh is below MemoryMax');
  assert.doesNotMatch(unit,/^MemoryDenyWriteExecute=/m);
  assert.doesNotMatch(unit,/User=root/);
  assert.doesNotMatch(unit,/--config-env/);
  assert.doesNotMatch(unit,/--trusted-simulator/);
});

test('backup check service and timer run daily as the service user', () => {
  assert.match(check,/backup-status/);
  assert.match(check,/--config-env=\/etc\/friends-defense\/friends-defense\.env/);
  assert.match(check,/^User=friends-defense$/m);
  assert.match(timer,/^OnCalendar=/m);
  assert.match(timer,/^Persistent=true$/m);
});

test('environment example has seven keys, the 8.2 host values and loads through the runtime loader', async () => {
  const env=parseEnv(envExample);
  assert.deepEqual(Object.keys(env).sort(),['ADMIN_TOKEN','COOKIE_SECURE','DATA_DIR','DISCORD_TOKEN','HOST','PORT','PUBLIC_ORIGIN']);
  assert.equal(env.PORT,'8083');
  assert.equal(env.HOST,'0.0.0.0');
  assert.equal(env.COOKIE_SECURE,'false');
  assert.equal(env.DISCORD_TOKEN,'');
  assert.equal(env.ADMIN_TOKEN,'');
  const {parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');
  const copy=join(fixture(),'example.env');
  writeFileSync(copy,envExample.replace(/^ADMIN_TOKEN=.*$/m,'ADMIN_TOKEN='+'x'.repeat(40)));
  const config=parseRuntimeConfig(['--config-env='+copy]);
  assert.equal(config.discordToken,'');
  assert.equal(config.source,'file');
});

test('nginx example proxies loopback with WebSocket upgrade and a 16 KiB body limit', () => {
  assert.match(nginx,/proxy_pass http:\/\/127\.0\.0\.1:8083;/);
  assert.match(nginx,/proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(nginx,/client_max_body_size 16k;/);
});

test('nftables example allows only the router address on port 8083', () => {
  assert.match(nft,/tcp dport 8083 accept/);
  assert.match(nft,/192\.0\.2\.1\/32/);
});

test('new deploy artifacts pass the strict release scan', () => {
  for(const relative of [...newFiles,'deploy/systemd/friends-defense.service','deploy/systemd/friends-defense.env.example'])
    assert.deepEqual(scanText(relative,read(relative),{strict:true}),[],relative);
});
