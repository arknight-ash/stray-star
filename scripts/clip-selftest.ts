import '../src/lib/load-env';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { encodeImage, averageImageEmbeddings } from '../src/lib/ai/image-embed';
import { IMAGE_EMBED_DIM } from '../src/lib/constants';
import { runIdentify } from '../src/lib/identify/pipeline';

const prisma = new PrismaClient();
let pass = 0;
let fail = 0;

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass += 1;
    console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);

(async () => {
  console.log('[1] CLIP 图像编码稳定性');
  const file = path.join(process.cwd(), 'public', 'animals', 'No.001.jpg');
  const other = path.join(process.cwd(), 'public', 'animals', 'No.003.jpg');
  const a = await encodeImage(fs.readFileSync(file));
  const a2 = await encodeImage(fs.readFileSync(file));
  const b = await encodeImage(fs.readFileSync(other));
  check('向量维度为 512', a?.length === IMAGE_EMBED_DIM, `${a?.length}`);
  check('同图余弦 = 1.000', !!a && !!a2 && cos(a, a2) > 0.9999, cos(a ?? [], a2 ?? []).toFixed(5));
  check(
    '异体余弦明显低于同图',
    !!a && !!b && cos(a, b) < 0.9,
    cos(a ?? [], b ?? []).toFixed(4),
  );
  check(
    '均值归一化仍是单位向量',
    Math.abs(cos(averageImageEmbeddings([a ?? [], a2 ?? []]), a ?? []) - 1) < 0.0001,
  );

  console.log('[2] 同图重复识别一致性');
  const makeFile = () =>
    new File([fs.readFileSync(file)], 'No.001.jpg', { type: 'image/jpeg' });
  const r1 = await runIdentify({ file: makeFile() });
  const r2 = await runIdentify({ file: makeFile() });
  check('两次都成功', r1.ok && r2.ok);
  if (r1.ok && r2.ok) {
    check('两次档位一致', r1.data.tier === r2.data.tier, `${r1.data.tier} / ${r2.data.tier}`);
    check(
      '两次置信度一致',
      Math.abs(r1.data.confidence - r2.data.confidence) < 0.001,
      `${r1.data.confidence} / ${r2.data.confidence}`,
    );
    check('识别到 No.001', r1.data.tier === 'matched' && (r1.data as any).animal?.code === 'No.001');
    check('无降级', !r1.data.degraded.image && !r1.data.degraded.vision);
  }

  console.log('[3] 归档照片识别覆盖率');
  const rows: Array<{ url: string; code: string }> = await prisma.$queryRaw`
    SELECT p."url", a."code" FROM "AnimalPhoto" p
    JOIN "Animal" a ON a."id" = p."animalId"
    WHERE p."imageEmbedding" IS NOT NULL
    ORDER BY a."code", p."createdAt"
  `;
  let matched = 0;
  let correct = 0;
  for (const row of rows) {
    const p = path.join(process.cwd(), 'public', row.url.replace(/^\/+/, ''));
    if (!fs.existsSync(p)) continue;
    const out = await runIdentify({ file: new File([fs.readFileSync(p)], path.basename(p), { type: 'image/jpeg' }) });
    if (!out.ok) continue;
    const got = out.data.matched ? (out.data as any).animal?.code : (out.data as any).candidates?.[0]?.code;
    if (out.data.tier === 'matched') matched += 1;
    if (got === row.code) correct += 1;
  }
  check('归档照片全部识别到正确个体', correct === rows.length, `${correct}/${rows.length}`);
  check('至少 6/7 达到 matched', matched >= Math.min(6, rows.length), `${matched}/${rows.length}`);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  await prisma.$disconnect();
  if (fail > 0) process.exit(1);
})().catch(async (err) => {
  console.error('自测异常:', err);
  await prisma.$disconnect();
  process.exit(1);
});
