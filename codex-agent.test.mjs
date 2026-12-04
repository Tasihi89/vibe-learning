import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileAccess } from './codex-agent.mjs';

test('project reads, approved sources and files-only writes enforce real directory boundaries', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-access-'));
  try {
    const project = path.join(temp, 'project');
    const source = path.join(temp, 'source');
    fs.mkdirSync(project); fs.mkdirSync(source);
    fs.writeFileSync(path.join(project, 'topic.json'), '{"title":"测试"}');
    fs.writeFileSync(path.join(source, 'lesson.txt'), 'approved lesson');
    fs.writeFileSync(path.join(temp, 'outside.txt'), 'private');
    const tools = fileAccess(project, [source]);
    assert.match(tools.read_file({ path: 'topic.json' }), /测试/);
    assert.equal(tools.read_file({ path: path.join(source, 'lesson.txt') }), 'approved lesson');
    const alias = path.join(temp, 'source-alias');
    fs.symlinkSync(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(tools.read_file({ path: path.join(alias, 'lesson.txt') }), 'approved lesson');
    assert.throws(() => tools.read_file({ path: '../outside.txt' }), /outside/);
    assert.throws(() => tools.write_file({ path: 'topic.json', text: 'overwrite' }), /outside/);
    assert.throws(() => tools.write_file({ path: 'files/../../outside.txt', text: 'overwrite' }), /outside/);
    assert.throws(() => tools.write_file({ path: path.join(source, 'lesson.txt'), text: 'overwrite' }), /outside/);
    assert.deepEqual(tools.write_file({ path: 'files/notes/速查.md', text: '递归要有出口' }), { saved: 'files/notes/速查.md' });
    assert.equal(fs.readFileSync(path.join(project, 'files/notes/速查.md'), 'utf8'), '递归要有出口');
    fs.symlinkSync(source, path.join(project, 'files', 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => tools.write_file({ path: 'files/escape/lesson.txt', text: 'overwrite' }), /Symlink/);
    assert.equal(fs.readFileSync(path.join(source, 'lesson.txt'), 'utf8'), 'approved lesson');
    assert.throws(() => fileAccess(project).read_file({ path: 'files/escape/lesson.txt' }), /Symlink/);
    assert.equal(fileAccess(project, [], true).read_file({ path: '../outside.txt' }), 'private');
    assert.throws(() => fileAccess(project, [], true).write_file({ path: '../outside.txt', text: 'overwrite' }), /outside/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
