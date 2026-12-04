import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const settings = JSON.parse(fs.readFileSync(new URL('./.vibe-learning-windows.json', import.meta.url), 'utf8'));
// Persist only the data location and port selected at setup, never credentials.
const allowed = ['VIBE_LEARNING_HOME','VIBE_LEARNING_PORT','VISUAL_LEARNING_HOME','VISUAL_LEARNING_PORT'];
for (const key of allowed) if (settings.env?.[key]) process.env[key] = settings.env[key];
const result = spawnSync(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url))], { env: process.env, windowsHide: true, stdio: 'inherit' });
process.exitCode = result.status ?? 1;
