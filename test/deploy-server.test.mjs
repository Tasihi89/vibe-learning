// 真的起服务、真的换版：好的版本要上线，各种坏的版本都要自己退回上一版
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO, 'scripts', 'deploy-server.mjs');
const RUNTIME = /^(?:[\w-]+\.(?:mjs|html|md)|package\.json|vendor|assets|antigravity)$/;
const SLUG = 'private-topic-name';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

test('上线脚本：好的换上，坏的退回，数据和登录都不受影响', { skip: process.platform === 'win32' }, async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vl-deploy-')));
  const at = (...p) => path.join(tmp, ...p);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const kill = () => { try { process.kill(Number(fs.readFileSync(at('pid'), 'utf8')), 'SIGKILL'); } catch { /* 没在跑 */ } };
  t.after(async () => { kill(); await sleep(200); fs.rmSync(tmp, { recursive: true, force: true }); });

  // 造一版：从仓库复制，再按需要弄坏。CODE 取文件时间，每一版错开一分钟（线上是各自的提交时间）
  let made = 0;
  const build = (dir, breakIt = () => {}) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(REPO)) if (RUNTIME.test(f)) fs.cpSync(path.join(REPO, f), path.join(dir, f), { recursive: true });
    breakIt((f, from, to) => {
      const s = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.ok(s.includes(from), `${f} 里找不到要弄坏的地方`);
      fs.writeFileSync(path.join(dir, f), s.replace(from, () => to));
    }, dir);
    const when = 1790000000 + 60 * ++made;
    for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), when, when);
  };

  const topic = at('data', SLUG);
  fs.mkdirSync(path.join(topic, 'data', 'qa'), { recursive: true });
  fs.writeFileSync(path.join(topic, 'topic.json'), JSON.stringify({ slug: SLUG, title: SLUG, scope: '测试', brief: '底稿', starters: ['问'] }));
  const salt = crypto.randomBytes(16);
  const env = {
    ...process.env, HOME: tmp, SENTRY_DSN: '', VIBE_LEARNING_DREAM: 'off',
    VIBE_LEARNING_HOME: at('data'), VIBE_LEARNING_PORT: String(port),
    VIBE_LEARNING_PASSWORD_HASH: `scrypt$1024$8$1$${salt.toString('base64')}$${crypto.scryptSync('test', salt, 32, { N: 1024, r: 8, p: 1 }).toString('base64')}`,
    VL_DEPLOY_DIR: at('deploy'), VL_DEPLOY_APP: at('app'), VL_DEPLOY_RESTART: `sh ${at('restart.sh')}`,
    VL_DEPLOY_UP_MS: '8000', VL_DEPLOY_STEADY_MS: '2500', VL_DEPLOY_IDLE_MS: '20000',
  };
  fs.writeFileSync(at('restart.sh'), `[ -f ${at('pid')} ] && kill -9 $(cat ${at('pid')}); sleep 0.3
${process.execPath} ${at('app')}/serve.mjs run >/dev/null 2>&1 &
echo $! > ${at('pid')}\n`);

  // 现在线上的一版。busy 改成看一个文件，好模拟「正在回答」
  build(at('deploy', 'releases', 'first'), (edit) => edit('serve.mjs', 'busy: LIVE_ASKS.size > 0', `busy: fs.existsSync(${JSON.stringify(at('answering'))})`));
  fs.symlinkSync(at('deploy', 'releases', 'first'), at('app'));
  execFileSync('sh', [at('restart.sh')], { env, stdio: 'ignore' });
  const vl = async () => { try { return await (await fetch(base + '/__vl')).json(); } catch { return null; } };
  for (let i = 0; i < 100 && !(await vl()); i++) await sleep(100);

  const deploy = (sha, breakIt, { onSwap } = {}) => {
    const src = at('src', sha);
    build(src, breakIt);
    execFileSync('tar', ['-czf', at('new.tar.gz'), '-C', src, '.']);
    const fd = fs.openSync(at('new.tar.gz'), 'r');
    const child = spawn(process.execPath, [SCRIPT], { env: { ...env, SSH_ORIGINAL_COMMAND: sha }, stdio: [fd, 'pipe', 'pipe'] });
    fs.closeSync(fd);
    let out = '';
    child.stderr.on('data', (d) => { out += d; });
    child.stdout.on('data', (d) => { out += d; if (onSwap && out.includes('换上新版')) onSwap(child); });
    return new Promise((ok) => child.on('exit', (code) => ok({ code, out })));
  };
  const live = () => path.basename(fs.realpathSync(at('app')));
  const siteOk = async (name) => {
    assert.equal(live(), name);
    assert.equal((await vl())?.code, String(fs.statSync(at('app', 'serve.mjs')).mtimeMs), '跑着的要就是这一版');
    assert.equal((await fetch(base + '/api/home')).status, 401);
    const token = fs.readFileSync(at('data', '.app-token'), 'utf8').trim();
    assert.equal((await fetch(`${base}/${SLUG}/`, { headers: { 'x-vl-token': token } })).status, 200);
  };
  const sha = (c) => c.repeat(40);

  await t.test('正在回答时先等，答完再换上好的版本', async () => {
    fs.writeFileSync(at('answering'), '');
    const { pid } = await vl();
    const run = deploy(sha('a'));
    await sleep(4000);
    assert.equal((await vl())?.pid, pid, '回答没写完，不能重启');
    fs.rmSync(at('answering'));
    const r = await run;
    assert.equal(r.code, 0, r.out);
    await siteOk(sha('a'));
    const [saved] = fs.readdirSync(at('deploy', 'backups'));
    assert.match(execFileSync('tar', ['-tzf', at('deploy', 'backups', saved)], { encoding: 'utf8' }), new RegExp(`${SLUG}/topic\\.json`));
    assert.equal(fs.statSync(at('deploy', 'backups', saved)).mode & 0o077, 0, '备份只有自己能读');
    assert.doesNotMatch(r.out, new RegExp(`${SLUG}|${tmp}`), '日志是公开的');
  });

  const broken = {
    '一启动就崩': [(edit) => edit('serve.mjs', 'const COLS =', "throw new Error('boom'); const COLS ="), '服务没起来'],
    '起来一秒后崩': [(edit) => edit('serve.mjs', 'const COLS =', 'setTimeout(() => process.exit(1), 1500); const COLS ='), '起来以后又停了|服务没起来'],
    '首页打不开': [(edit, dir) => fs.rmSync(path.join(dir, 'home.html')), '首页打不开'],
    '学习页打不开': [(edit, dir) => fs.rmSync(path.join(dir, 'template.html')), '学习页打不开'],
    '不登录也能进': [(edit) => edit('access.mjs', 'if (!h) return false;', 'return false;'), '登录页打不开'],
    '登录页正常，不登录却看得到内容': [(edit) => edit('access.mjs', "return json(res, 401, { error: 'login' }), true;", 'return false;'), '没登录也能看到内容'],
  };
  for (const [name, [breakIt, why]] of Object.entries(broken)) {
    await t.test(`${name}：退回上一版`, async () => {
      const r = await deploy(sha('b'), breakIt);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(why));
      assert.match(r.out, /已退回上一版，网站正常/);
      assert.doesNotMatch(r.out, new RegExp(`${SLUG}|${tmp}|boom`), '日志是公开的');
      await siteOk(sha('a'));
    });
  }

  await t.test('换到一半 CI 断线：自己退回来', async () => {
    const r = await deploy(sha('c'), broken['一启动就崩'][0], { onSwap: (child) => { child.stdout.destroy(); child.stderr.destroy(); child.kill('SIGHUP'); } });
    assert.equal(r.code, 1);
    await siteOk(sha('a'));
  });

  await t.test('包不完整、提交号不对、没装好：都不动网站', async () => {
    const { pid } = await vl();
    assert.equal((await deploy(sha('d'), (edit, dir) => fs.rmSync(path.join(dir, 'serve.mjs')))).code, 1);
    assert.equal((await deploy('main; id')).code, 1);
    assert.equal((await vl()).pid, pid);
    await siteOk(sha('a'));
  });

  await t.test('再上一个好的版本：只留它和上一版', async () => {
    const r = await deploy(sha('e'));
    assert.equal(r.code, 0, r.out);
    await siteOk(sha('e'));
    assert.deepEqual(fs.readdirSync(at('deploy', 'releases')).sort(), [sha('a'), sha('e'), 'first'].sort());
    assert.ok(fs.readdirSync(at('deploy', 'backups')).length <= 5);
  });
});

test('上线流程：只有 main 能用钥匙，默认关着，自动合并后会启动它', () => {
  const read = (f) => fs.readFileSync(path.join(REPO, '.github', 'workflows', f), 'utf8');
  const [deploy, notify] = read('deploy.yml').split(/^ {2}notify:$/m);
  assert.match(deploy, /vars\.VL_DEPLOY == 'on' && github\.ref == 'refs\/heads\/main'/);
  assert.match(deploy, /^ {4}environment: production$/m);
  assert.match(deploy, /StrictHostKeyChecking=yes/);
  assert.doesNotMatch(deploy, /: write/);
  assert.doesNotMatch(notify, /secrets\./);
  assert.match(read('stitch-auto-merge.yml'), /- name: Deploy\n\s+if: steps\.merge\.outputs\.merged == 'true'[\s\S]*?workflow_id: 'deploy\.yml', ref: 'main'/);
});
