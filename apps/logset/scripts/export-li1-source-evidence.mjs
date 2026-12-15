import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const args = Object.fromEntries(process.argv.slice(2).map((arg, index, all) => arg.startsWith('--') ? [arg.slice(2), all[index + 1]] : []).filter(pair => pair.length));
for (const key of ['logset', 'links', 'circles', 'output', 'migration']) if (!args[key]) throw new Error(`--${key} が必要です。`);
const uuid = z.uuid();
const outputs = z.array(z.object({ id: uuid, li1_link_id: uuid.nullable(), li1_url: z.url().nullable(), circle_id: uuid, work_id: uuid }).strict());
const links = z.array(z.object({ id: uuid, code: z.string().regex(/^[A-Za-z0-9_-]{7}$/u), circle_id: uuid, work_id: uuid.nullable(), source: z.enum(['manual', 'banner', 'logset']) }).strict());
const circles = z.array(z.object({ id: uuid, owner_user_id: uuid }).strict());
const read = async (file, schema) => schema.parse(JSON.parse(await readFile(file, 'utf8')));
const [issued, currentLinks, currentCircles] = await Promise.all([read(args.logset, outputs), read(args.links, links), read(args.circles, circles)]);
for (const [name, rows] of [['outputs', issued], ['links', currentLinks], ['circles', currentCircles]]) if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error(`${name} の ID が重複しています。`);
if (new Set(currentLinks.map(link => link.code)).size !== currentLinks.length) throw new Error('links の code が重複しています。');
const records = [];
const conflicts = [];
const evidence = [];
for (const output of issued) {
  const url = output.li1_url && new URL(output.li1_url);
  const code = url && /^\/([A-Za-z0-9_-]{7})$/u.exec(url.pathname)?.[1];
  const link = currentLinks.find(link => link.code === code);
  const circle = currentCircles.find(circle => circle.id === output.circle_id);
  const duplicate = issued.some(other => other.id !== output.id && other.li1_url === output.li1_url);
  const reason = !output.li1_link_id || !url || url.origin !== 'https://links.releasekit.example.com' || url.username || url.password || url.search || url.hash || !code ? 'invalid-evidence'
    : duplicate ? 'duplicate-evidence' : !link || link.id !== output.li1_link_id ? 'missing'
    : !circle || link.circle_id !== output.circle_id ? 'circle'
    : link.source === 'banner' ? 'source' : link.work_id !== null && link.work_id !== output.work_id ? 'work' : null;
  const outputRowUuid = output.id;
  if (reason) { conflicts.push({ evidenceId: outputRowUuid, code: code ?? null, reason }); continue; }
  records.push({ code, circleId: output.circle_id, workId: output.work_id, source: 'logset', evidenceId: outputRowUuid });
  evidence.push({ outputId: outputRowUuid, linkId: link.id, code, circleId: circle.id, ownerUserId: circle.owner_user_id, before: { source: link.source, workId: link.work_id }, plannedAfter: { source: 'logset', workId: output.work_id } });
}
await mkdir(args.output, { recursive: true });
await writeFile(path.join(args.output, 'evidence.json'), JSON.stringify({ migrationId: args.migration, evidence, conflicts }, null, 2));
for (let index = 0; index < records.length; index += 100) {
  const batch = index / 100 + 1;
  await writeFile(path.join(args.output, `dry-run-${batch}.json`), JSON.stringify({ migrationId: `${args.migration}-${batch}`, dryRun: true, records: records.slice(index, index + 100) }, null, 2));
}
console.log(JSON.stringify({ matched: records.length, conflicts: conflicts.length, batches: Math.ceil(records.length / 100), output: path.resolve(args.output) }));
