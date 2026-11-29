// 新一轮合成资料封存：小组把另一轮 program.txt 与 records.json 放进目录后，
// 运行 node new-round.mjs <目录> 重算 manifest.json（SHA-256），
// 之后即可用 node replay.mjs <目录> 检查他们提出的观察顺序。
import { readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function sealFolder(folder) {
  const manifest = {};
  for (const name of ['program.txt', 'records.json']) {
    const path = join(folder, name);
    await access(path); // 缺文件时给出明确错误
    manifest[name] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const folder = process.argv[2];
  if (!folder) {
    console.error('用法: node new-round.mjs <资料目录>');
    process.exit(2);
  }
  const manifest = await sealFolder(folder);
  console.log(`已封存 ${folder}：${Object.keys(manifest).join('、')} 的 SHA-256 已写入 manifest.json`);
}
