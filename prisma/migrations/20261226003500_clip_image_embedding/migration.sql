-- CLIP 视觉塔（Xenova/clip-vit-base-patch32，512 维）图像向量。
-- 与文本向量（vector(1536)）分开存：同一张照片的 CLIP 余弦接近 1.0，
-- 而「看图写中文特征」的文本向量会随措辞波动，不能作为身份主证据。
ALTER TABLE "Animal" ADD COLUMN "imageEmbedding" vector(512);
ALTER TABLE "AnimalPhoto" ADD COLUMN "imageEmbedding" vector(512);

-- 与查询里的 <=> 运算符保持一致，否则索引不会被用上
CREATE INDEX "Animal_imageEmbedding_hnsw" ON "Animal" USING hnsw ("imageEmbedding" vector_cosine_ops);
CREATE INDEX "AnimalPhoto_imageEmbedding_hnsw" ON "AnimalPhoto" USING hnsw ("imageEmbedding" vector_cosine_ops);
