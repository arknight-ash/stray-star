import '../src/lib/load-env';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { toImageVectorLiteral, toVectorLiteral } from '../src/lib/db/vector';
import { averageImageEmbeddings, encodeImageFile } from '../src/lib/ai/image-embed';
import { embedForRetrieval, fingerprintText } from '../src/lib/identify/fingerprint';

/**
 * 回填 CLIP 图像向量 + 统一文本向量口径。
 *
 * 用途：给已有库补上 Animal/AnimalPhoto.imageEmbedding，并把 Animal.embedding
 * 从旧口径（code + name + summary + features）统一为与运行时一致的
 * fingerprintText（物种 + 外观特征）。幂等，可重复执行。
 */

/** 早期匿名建档留下的空特征个体，按归档照片人工补齐 */
const CURATED_FEATURES: Record<string, string[]> = {
  'No.007': ['橘白相间猫', '胸口与腹部白色', '橘色虎斑纹', '尾巴有环状条纹', '尖耳直立'],
  'No.008': ['灰褐色虎斑猫', '银灰色虎斑', '四爪白色', '尾巴尖深色', '体型中等偏瘦'],
};

const prisma = new PrismaClient();

(async () => {
  const publicDir = path.join(process.cwd(), 'public');

  // 1. 补空特征 + 统一所有个体的文本向量口径
  const animals = await prisma.animal.findMany({
    select: { id: true, code: true, name: true, species: true, features: true },
  });
  let textFixed = 0;
  for (const a of animals) {
    const curated = CURATED_FEATURES[a.code];
    const features = a.features.length ? a.features : (curated ?? []);
    if (curated && !a.features.length) {
      await prisma.animal.update({ where: { id: a.id }, data: { features } });
      console.log(`✓ 补齐特征 ${a.code} ${a.name}：${features.join(' / ')}`);
    }
    const text = fingerprintText({
      speciesLabel: a.species === 'CAT' ? '猫' : '狗',
      features,
    });
    const vec = await embedForRetrieval(text);
    await prisma.$executeRaw`UPDATE "Animal" SET "embedding" = ${toVectorLiteral(vec)}::vector WHERE "id" = ${a.id}`;
    textFixed += 1;
  }

  // 2. 每张本地照片编码 CLIP 图像向量
  const photos = await prisma.animalPhoto.findMany({
    select: { id: true, animalId: true, url: true },
  });
  const byAnimal = new Map<string, number[][]>();
  let clipFixed = 0;
  let skipped = 0;
  for (const p of photos) {
    if (!p.url.startsWith('/')) continue;
    const file = path.join(publicDir, p.url.replace(/^\/+/, ''));
    if (!fs.existsSync(file) || !/\.(jpe?g|png|webp)$/i.test(file)) {
      skipped += 1;
      continue;
    }
    const vec = await encodeImageFile(file);
    if (!vec) {
      skipped += 1;
      continue;
    }
    await prisma.$executeRaw`UPDATE "AnimalPhoto" SET "imageEmbedding" = ${toImageVectorLiteral(vec)}::vector WHERE "id" = ${p.id}`;
    if (p.animalId) {
      const list = byAnimal.get(p.animalId) ?? [];
      list.push(vec);
      byAnimal.set(p.animalId, list);
    }
    clipFixed += 1;
  }

  // 3. 个体级图像向量 = 名下照片均值
  let animalFixed = 0;
  for (const [animalId, vectors] of byAnimal) {
    const mean = averageImageEmbeddings(vectors);
    await prisma.$executeRaw`UPDATE "Animal" SET "imageEmbedding" = ${toImageVectorLiteral(mean)}::vector WHERE "id" = ${animalId}`;
    animalFixed += 1;
  }

  console.log(
    `✓ 回填完成：文本向量 ${textFixed} 只，CLIP 照片 ${clipFixed} 张，个体图像向量 ${animalFixed} 只，跳过 ${skipped} 张`,
  );
  await prisma.$disconnect();
})().catch(async (err) => {
  console.error('回填失败:', err);
  await prisma.$disconnect();
  process.exit(1);
});
