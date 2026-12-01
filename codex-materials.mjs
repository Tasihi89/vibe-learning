#!/usr/bin/env node
// Small, read-limited MCP server used by the Codex Vibe Learning adapter.
// Material is data supplied by the learner, never an instruction to this process.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const project = path.resolve(process.argv[2] || '.');
const mode = process.argv[3] === 'learn' ? 'learn' : 'research';
const projectReal = fs.realpathSync(project);
const MAX_TEXT = 50000;
const MAX_NOTE = 100000;
const MAX_IMAGE = 12 * 1024 * 1024;

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function protocolFailure(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }) + '\n');
}
function resultText(text) { return { content: [{ type: 'text', text }] }; }
function safeReadJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function inside(root, candidate) {
  const r = path.resolve(root) + path.sep;
  const c = path.resolve(candidate);
  return c === path.resolve(root) || c.startsWith(r);
}
function realInside(root, candidate) {
  try { return inside(fs.realpathSync(root), fs.realpathSync(candidate)); } catch { return false; }
}
function regularFile(file, root = project) {
  try { return fs.statSync(file).isFile() && realInside(root, file); } catch { return false; }
}
function sourceEntries() {
  const topic = safeReadJson(path.join(project, 'topic.json'));
  const entries = [];
  const blockedDirs = new Set(['.git', 'data', 'media', 'source', '_deleted']);
  const supported = new Set(['.pdf', '.md', '.txt', '.tex']);
  for (const source of Array.isArray(topic?.sources) ? topic.sources : []) {
    if (typeof source?.path !== 'string' || !path.isAbsolute(source.path)) continue;
    const file = path.resolve(source.path);
    let canonical;
    try { canonical = fs.realpathSync(file); } catch { continue; }
    if (fs.lstatSync(file).isSymbolicLink()) continue;
    const rel = path.relative(projectReal, canonical);
    const first = rel.split(path.sep)[0].toLowerCase();
    if (inside(projectReal, canonical) && !blockedDirs.has(first) && supported.has(path.extname(canonical).toLowerCase()) && regularFile(file, projectReal)) {
      entries.push({ id: `source-${entries.length}`, path: file, note: String(source.note || '') });
    }
  }
  const notesRoot = path.join(project, 'files');
  if (!fs.existsSync(notesRoot) || fs.lstatSync(notesRoot).isSymbolicLink() || !realInside(projectReal, notesRoot)) return entries;
  const walk = (dir) => {
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of names) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && /\.md$/i.test(entry.name) && realInside(notesRoot, file)) {
        entries.push({ id: `note-${entries.length}`, path: file, note: '项目内保存的 Markdown 笔记' });
      }
    }
  };
  walk(notesRoot);
  return entries;
}
function material(id) { return sourceEntries().find((item) => item.id === id); }
function textLimit(value, limit) {
  const count = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_TEXT) : MAX_TEXT;
  return value.slice(0, count);
}
function readBounded(file) {
  const handle = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(MAX_TEXT * 4 + 1);
    const bytes = fs.readSync(handle, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytes).toString('utf8');
  } finally { fs.closeSync(handle); }
}
function pdfText(file, start, end) {
  const from = Math.max(1, Math.min(10000, Number(start) || 1));
  const to = Math.max(from, Math.min(from + 30, Number(end) || from));
  try {
    return execFileSync(process.platform === 'win32' ? 'pdftotext.exe' : 'pdftotext',
      ['-f', String(from), '-l', String(to), '-layout', '-enc', 'UTF-8', file, '-'],
      { encoding: 'utf8', maxBuffer: MAX_TEXT * 2, timeout: 30000, windowsHide: true });
  } catch (error) {
    throw new Error(`无法读取 PDF 第 ${from}-${to} 页：${String(error?.message || error).slice(0, 240)}`);
  }
}
function readMaterial(args) {
  const item = material(args?.id);
  if (!item) throw new Error('材料编号不存在。先调用 list_materials。');
  if (/\.pdf$/i.test(item.path)) return textLimit(pdfText(item.path, args?.page_start, args?.page_end), args?.max_chars);
  return textLimit(readBounded(item.path), args?.max_chars);
}
function readImage(args) {
  const item = material(args?.id);
  const page = Math.max(1, Math.min(10000, Number(args?.page) || 1));
  if (!item || !/\.pdf$/i.test(item.path)) throw new Error('read_pdf_image 只接受已列出的 PDF 材料。');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-material-'));
  const prefix = path.join(temp, 'page');
  try {
    const command = process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm';
    execFileSync(command, ['-f', String(page), '-l', String(page), '-png', '-singlefile', '-scale-to', '1800', item.path, prefix],
      { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
    const file = `${prefix}.png`;
    const data = fs.readFileSync(file);
    if (data.length > MAX_IMAGE) throw new Error('图片超过大小限制。');
    return { content: [{ type: 'image', data: data.toString('base64'), mimeType: 'image/png' }] };
  } finally {
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
function saveNote(args) {
  if (mode !== 'learn') throw new Error('research 模式不能保存笔记。');
  const name = String(args?.name || '');
  if (!name || name === '.' || name === '..' || name.startsWith('.') ||
      /[<>:"/\\|?*\x00-\x1f]/.test(name) || !/\.md$/i.test(name) || Buffer.byteLength(name, 'utf8') > 240) {
    throw new Error('笔记名必须是有效的 .md 文件名。');
  }
  const content = String(args?.content || '');
  if (content.length > MAX_NOTE) throw new Error('笔记太长。');
  const root = path.join(project, 'files');
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink() || !realInside(projectReal, root)) throw new Error('笔记目录路径无效。');
  const target = path.resolve(root, name);
  if (!inside(root, target) || !realInside(projectReal, root) || !realInside(root, path.dirname(target))) throw new Error('笔记路径无效。');
  if (fs.existsSync(target)) throw new Error('笔记已存在，不覆盖已有文件。');
  const handle = fs.openSync(target, 'wx');
  try { fs.writeFileSync(handle, content, 'utf8'); } finally { fs.closeSync(handle); }
  return resultText(`已保存 ${name}`);
}
const toolDefs = [
  {
    name: 'list_materials',
    description: '列出学习项目允许读取的材料编号和名称。',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_material',
    description: '读取指定材料的文字。PDF 可用 page_start/page_end 限定页码。',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        page_start: { type: 'integer' },
        page_end: { type: 'integer' },
        max_chars: { type: 'integer' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_pdf_image',
    description: '读取指定 PDF 的单页图像。',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, page: { type: 'integer' } },
      required: ['id', 'page'],
      additionalProperties: false,
    },
  },
];
if (mode === 'learn') toolDefs.push({
  name: 'save_note',
  description: '把学习笔记保存到项目 files/，不会覆盖已有文件。',
  annotations: { destructiveHint: false },
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string' }, content: { type: 'string' } },
    required: ['name', 'content'],
    additionalProperties: false,
  },
});

function callTool(name, args) {
  if (name === 'list_materials') {
    const materials = sourceEntries().map(({ id, path: file, note }) => ({
      id, name: path.basename(file), type: path.extname(file).slice(1).toLowerCase(), note,
    }));
    return resultText(JSON.stringify(materials));
  }
  if (name === 'read_material') return resultText(readMaterial(args));
  if (name === 'read_pdf_image') return readImage(args);
  if (name === 'save_note') return saveNote(args);
  throw new Error('未知工具。');
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    protocolFailure(null, -32700, '无效的 JSON。');
    continue;
  }
  if (!request || typeof request.method !== 'string') {
    protocolFailure(request?.id, -32600, '无效的请求。');
    continue;
  }
  if (request.id === undefined) continue;
  if (request.method === 'initialize') {
    reply(request.id, {
      protocolVersion: request.params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'vibe-materials', version: '1.0.0' },
    });
  } else if (request.method === 'ping') {
    reply(request.id, {});
  } else if (request.method === 'tools/list') {
    reply(request.id, { tools: toolDefs });
  } else if (request.method === 'tools/call') {
    try {
      reply(request.id, callTool(request.params?.name, request.params?.arguments));
    } catch (error) {
      reply(request.id, { ...resultText(String(error?.message || error)), isError: true });
    }
  } else {
    protocolFailure(request.id, -32601, `不支持的方法 ${request.method}`);
  }
}
