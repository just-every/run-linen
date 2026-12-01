const knowledgeKey = /^([^/]+)\/knowledge\/([^/]+)\/([^/]+)$/;

async function attachmentInventory(db, table) {
  if (!table) return new Map();
  const { results } = await db.prepare(
    `SELECT workspace_id || '/knowledge/' || article_id || '/' || id AS key, size
    FROM "${table.replaceAll('"', '""')}"`,
  ).all();
  return new Map(results.map(({ key, size }) => [key, size]));
}

// RER lists the whole shared bucket. An in-flight upload or pending erasure
// can leave article bytes without a row. Archive only currently retained files.
export async function knowledgeAttachmentExportBucket({ DB, ATTACHMENTS }) {
  const inventory = await attachmentInventory(DB, 'work_knowledge_attachments');
  const listed = new Set();
  return {
    async list(options) {
      const page = await ATTACHMENTS.list(options);
      const objects = page.objects.filter(({ key, size }) => {
        if (!knowledgeKey.test(key)) return true;
        if (!inventory.has(key)) return false;
        if (inventory.get(key) !== size) throw new Error('Knowledge attachment size changed during export');
        listed.add(key);
        return true;
      });
      if (!page.truncated && listed.size !== inventory.size)
        throw new Error('Knowledge attachment bytes missing during export');
      return { ...page, objects };
    },
    async get(key, options) {
      const object = await ATTACHMENTS.get(key, options);
      const article = key.match(knowledgeKey);
      if (article && !await DB.prepare(
        'SELECT 1 FROM work_knowledge_attachments WHERE workspace_id=? AND article_id=? AND id=?',
      ).bind(...article.slice(1)).first()) return null;
      return object;
    },
  };
}

export async function validateKnowledgeAttachmentArchive({ db, tables, manifest }) {
  const inventory = await attachmentInventory(db, tables.work_knowledge_attachments);
  const objects = manifest.objects.filter(({ bucket, key }) => bucket === 'ATTACHMENTS' && knowledgeKey.test(key));
  return objects.length === inventory.size && objects.every(({ key, size }) => inventory.get(key) === size);
}
