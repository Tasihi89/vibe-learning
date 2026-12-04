// Deterministic app-server peer: no account, model request, or credentials needed.
import readline from 'node:readline';
import assert from 'node:assert/strict';
if (process.argv[2] === 'login' && process.argv[3] === 'status') {
  console.log('Logged in (test fixture)');
  process.exit(0);
}
const mode = process.env.VL_TEST_MODE;
const send = o => process.stdout.write(JSON.stringify(o) + '\n');
const notify = (method, params) => send({ method, params });
readline.createInterface({ input: process.stdin }).on('line', line => {
  const o = JSON.parse(line);
  if (o.method === 'initialize') send({ id: o.id, result: {} });
  else if (o.method === 'config/read') send({ id: o.id, result: { config: { mcp_servers: { personal: { command: 'unused' } } } } });
  else if (o.method === 'skills/list') send({ id: o.id, result: { data: [{ skills: [{ name: 'personal-skill' }] }] } });
  else if (o.method === 'thread/start') {
    assert.equal(o.params.sandbox, 'read-only');
    assert.equal(o.params.approvalPolicy, 'never');
    assert.equal(o.params.config['features.shell_tool'], false);
    assert.equal(o.params.config.mcp_servers.personal.enabled, false);
    assert.ok(o.params.config.skills.config.some(s => s.name === 'personal-skill' && !s.enabled));
    send({ id: o.id, result: { thread: { id: 'mock-thread' }, model: 'mock-model' } });
  } else if (o.method === 'turn/start') {
    send({ id: o.id, result: { turn: { id: 'mock-turn' } } });
    if (mode === 'cancel') return;
    if (mode === 'tools') {
      send({ id: 100, method: 'item/tool/call', params: { tool: 'write_file', arguments: { path: '../escape.md', text: 'denied' } } });
      return;
    }
    notify('item/started', { item: { id: 'comment', type: 'agentMessage', phase: 'commentary' } });
    notify('item/agentMessage/delta', { itemId: 'comment', delta: 'not answer text' });
    notify('item/started', { item: { id: 'answer', type: 'agentMessage', phase: 'final_answer' } });
    notify('item/agentMessage/delta', { itemId: 'answer', delta: '{"ok":' });
    if (mode === 'early-exit') return process.exit(0);
    if (mode === 'failure') return notify('turn/completed', { turn: { status: 'failed', error: { message: '401 unauthorized' } } });
    notify('item/agentMessage/delta', { itemId: 'answer', delta: 'true}' });
    notify('turn/completed', { turn: { status: 'completed' } });
  } else if (o.id === 100 && o.result) {
    assert.equal(o.result.success, false);
    send({ id: 101, method: 'item/tool/call', params: { tool: 'write_file', arguments: { path: 'files/速查.md', text: 'safe note' } } });
  } else if (o.id === 101 && o.result) {
    assert.equal(o.result.success, true);
    notify('item/agentMessage/delta', { itemId: 'answer', delta: '{"saved":true}' });
    notify('turn/completed', { turn: { status: 'completed' } });
  }
});
